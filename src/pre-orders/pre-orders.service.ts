import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CreatePreOrderDto } from './dto/create-pre-order.dto';
import { UpdatePreOrderDto } from './dto/update-pre-order.dto';
import { ActiveUser } from '../harvests/harvests.service';

// Pre-orders that still reserve harvest quantity
const ACTIVE_STATUSES = ['PENDING', 'CONFIRMED'];
// Harvests that accept new pre-orders
const OPEN_HARVEST_STATUSES = ['UPCOMING', 'READY'];

// Allowed status changes
const CONSUMER_TRANSITIONS: Record<string, string[]> = {
  PENDING: ['CANCELLED'],
  CONFIRMED: ['CANCELLED'],
};
const FARMER_TRANSITIONS: Record<string, string[]> = {
  PENDING: ['CONFIRMED', 'CANCELLED'],
  CONFIRMED: ['COMPLETED', 'CANCELLED'],
};

@Injectable()
export class PreOrdersService {
  constructor(private prisma: PrismaService) {}

  private readonly preOrderInclude = {
    consumer: {
      select: {
        user_id: true,
        user_name: true,
        user_email: true,
        user_phone: true,
        user_location: true,
      },
    },
    pre_order_status: true,
    payment: {
      include: {
        invoice: true,
        payment_status: true,
        payment_method: true,
      },
    },
    harvest: {
      include: {
        crop: true,
        unit: true,
        harvest_status: true,
        farmer: {
          select: {
            user_id: true,
            user_name: true,
            user_location: true,
            user_phone: true,
          },
        },
      },
    },
  };

  private async statusByName(name: string) {
    const status = await this.prisma.pre_order_statuses.findFirst({
      where: {
        pre_order_status_name: { equals: name, mode: 'insensitive' },
      },
    });
    if (!status) {
      throw new BadRequestException(`${name} pre-order status is not seeded`);
    }
    return status;
  }

  // Quantity already reserved by PENDING + CONFIRMED pre-orders on a harvest
  private async reservedQuantity(
    client: { pre_orders: PrismaService['pre_orders'] },
    harvestId: number,
    excludePreOrderId?: number,
  ) {
    const result = await client.pre_orders.aggregate({
      _sum: { pre_order_quantity: true },
      where: {
        harvest_id: harvestId,
        ...(excludePreOrderId !== undefined && {
          pre_order_id: { not: excludePreOrderId },
        }),
        pre_order_status: {
          pre_order_status_name: { in: ACTIVE_STATUSES },
        },
      },
    });
    return Number(result._sum.pre_order_quantity ?? 0);
  }

  async create(consumerId: number, dto: CreatePreOrderDto) {
    const harvest = await this.prisma.harvests.findUnique({
      where: { harvest_id: dto.harvest_id },
      include: { harvest_status: true },
    });

    if (!harvest) {
      throw new BadRequestException('Invalid harvest_id');
    }

    if (harvest.farmer_id === consumerId) {
      throw new BadRequestException('You cannot pre-order your own harvest');
    }

    if (
      !OPEN_HARVEST_STATUSES.includes(
        harvest.harvest_status.harvest_status_name.toUpperCase(),
      )
    ) {
      throw new BadRequestException(
        'This harvest is no longer accepting pre-orders',
      );
    }

    // A new pre-order always starts as PENDING
    const pendingStatus = await this.statusByName('PENDING');

    return this.prisma.$transaction(async (tx) => {
      // Lock the harvest row so two simultaneous pre-orders cannot overbook it
      await tx.$queryRaw`SELECT harvest_id FROM harvests WHERE harvest_id = ${dto.harvest_id} FOR UPDATE`;

      // Prevent duplicate active pre-order by the same consumer on the same harvest
      const existingActiveOrder = await tx.pre_orders.findFirst({
        where: {
          harvest_id: dto.harvest_id,
          consumer_id: consumerId,
          pre_order_status: {
            pre_order_status_name: { in: ACTIVE_STATUSES },
          },
        },
      });
      if (existingActiveOrder) {
        throw new ConflictException(
          `You already have an active pre-order (#${existingActiveOrder.pre_order_id}) for this harvest`,
        );
      }

      const reserved = await this.reservedQuantity(tx, dto.harvest_id);
      const remaining = Number(
        (Number(harvest.harvest_quantity) - reserved).toFixed(2),
      );
      if (Number(dto.pre_order_quantity) > remaining) {
        throw new BadRequestException(`Only ${remaining} left for this harvest`);
      }

      return tx.pre_orders.create({
        data: {
          harvest_id: dto.harvest_id,
          consumer_id: consumerId,
          pre_order_status_id: pendingStatus.pre_order_status_id,
          pre_order_quantity: dto.pre_order_quantity,
        },
        include: this.preOrderInclude,
      });
    });
  }

  async findAllForUser(user: ActiveUser) {
    if (user.role === 'FARMER') {
      return this.prisma.pre_orders.findMany({
        where: {
          harvest: {
            farmer_id: user.user_id,
          },
        },
        include: this.preOrderInclude,
        orderBy: { created_at: 'desc' },
      });
    }

    return this.prisma.pre_orders.findMany({
      where: {
        consumer_id: user.user_id,
      },
      include: this.preOrderInclude,
      orderBy: { created_at: 'desc' },
    });
  }

  async findOne(preOrderId: number, user: ActiveUser) {
    const preOrder = await this.prisma.pre_orders.findUnique({
      where: { pre_order_id: preOrderId },
      include: this.preOrderInclude,
    });

    if (!preOrder) {
      throw new NotFoundException(`Pre-order #${preOrderId} not found`);
    }

    const isConsumerOwner = preOrder.consumer_id === user.user_id;
    const isHarvestFarmer = preOrder.harvest.farmer_id === user.user_id;

    if (!isConsumerOwner && !isHarvestFarmer) {
      throw new ForbiddenException('You do not have access to this pre-order');
    }

    return preOrder;
  }

  async update(preOrderId: number, user: ActiveUser, dto: UpdatePreOrderDto) {
    const preOrder = await this.findOne(preOrderId, user);

    const isConsumerOwner = preOrder.consumer_id === user.user_id;
    const isHarvestFarmer = preOrder.harvest.farmer_id === user.user_id;

    if (
      dto.pre_order_quantity === undefined &&
      dto.pre_order_status_id === undefined
    ) {
      throw new BadRequestException('Nothing to update');
    }

    const current = preOrder.pre_order_status.pre_order_status_name.toUpperCase();

    // ----- status change -----
    if (dto.pre_order_status_id !== undefined) {
      const target = await this.prisma.pre_order_statuses.findUnique({
        where: { pre_order_status_id: dto.pre_order_status_id },
      });
      if (!target) {
        throw new BadRequestException('Invalid pre_order_status_id');
      }

      const to = target.pre_order_status_name.toUpperCase();
      const allowed = isHarvestFarmer
        ? FARMER_TRANSITIONS
        : CONSUMER_TRANSITIONS;

      if (!(allowed[current] ?? []).includes(to)) {
        throw new BadRequestException(
          `Cannot change pre-order status from ${current} to ${to}`,
        );
      }

      if (to === 'CANCELLED' && preOrder.payment) {
        const paymentStatus =
          preOrder.payment.payment_status.payment_status_name.toUpperCase();
        if (paymentStatus === 'PAID') {
          throw new BadRequestException(
            'This pre-order has a PAID payment; refund the payment before cancelling',
          );
        }
        if (isConsumerOwner) {
          throw new BadRequestException(
            'This pre-order already has a payment, so it cannot be cancelled here',
          );
        }
      }
    }

    // ----- quantity change -----
    if (dto.pre_order_quantity !== undefined) {
      if (!isConsumerOwner) {
        throw new ForbiddenException(
          'Only the consumer who placed the pre-order can change its quantity',
        );
      }
      if (!ACTIVE_STATUSES.includes(current)) {
        throw new BadRequestException(
          'Only PENDING or CONFIRMED pre-orders can be changed',
        );
      }
      if (preOrder.payment) {
        throw new BadRequestException(
          'Quantity cannot be changed once a payment exists',
        );
      }
    }

    return this.prisma.$transaction(async (tx) => {
      if (dto.pre_order_quantity !== undefined) {
        await tx.$queryRaw`SELECT harvest_id FROM harvests WHERE harvest_id = ${preOrder.harvest_id} FOR UPDATE`;

        const reserved = await this.reservedQuantity(
          tx,
          preOrder.harvest_id,
          preOrderId,
        );
        const remaining = Number(
          (Number(preOrder.harvest.harvest_quantity) - reserved).toFixed(2),
        );
        if (Number(dto.pre_order_quantity) > remaining) {
          throw new BadRequestException(
            `Only ${remaining} left for this harvest`,
          );
        }
      }

      return tx.pre_orders.update({
        where: { pre_order_id: preOrderId },
        data: {
          ...(dto.pre_order_quantity !== undefined && {
            pre_order_quantity: dto.pre_order_quantity,
          }),
          ...(dto.pre_order_status_id !== undefined && {
            pre_order_status_id: dto.pre_order_status_id,
          }),
        },
        include: this.preOrderInclude,
      });
    });
  }

  async remove(preOrderId: number, user: ActiveUser) {
    const preOrder = await this.findOne(preOrderId, user);

    if (preOrder.consumer_id !== user.user_id) {
      throw new ForbiddenException('You can only delete your own pre-orders');
    }

    if (preOrder.payment) {
      throw new ConflictException(
        'This pre-order already has a payment and cannot be deleted. Cancel it instead.',
      );
    }

    const reviewCount = await this.prisma.reviews.count({
      where: { pre_order_id: preOrderId },
    });
    if (reviewCount > 0) {
      throw new ConflictException(
        'This pre-order has a review and cannot be deleted.',
      );
    }

    await this.prisma.pre_orders.delete({
      where: { pre_order_id: preOrderId },
    });

    return { deleted: true, pre_order_id: preOrderId };
  }
}