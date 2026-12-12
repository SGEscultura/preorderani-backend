import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CreateHarvestDto } from './dto/create-harvest.dto';
import { UpdateHarvestDto } from './dto/update-harvest.dto';

export interface ActiveUser {
  user_id: number;
  user_name: string;
  user_email: string;
  role_id: number;
  role: string;
}

export interface HarvestFilters {
  crop_id?: number;
  location?: string;
}

// Pre-orders that still reserve harvest quantity
const ACTIVE_PRE_ORDER_STATUSES = ['PENDING', 'CONFIRMED'];
// Harvests that consumers can see and order from
const OPEN_HARVEST_STATUSES = ['UPCOMING', 'READY'];
// Allowed harvest status changes (same as the documentation)
const HARVEST_TRANSITIONS: Record<string, string[]> = {
  UPCOMING: ['READY', 'CANCELLED'],
  READY: ['COMPLETED', 'CANCELLED'],
  COMPLETED: [],
  CANCELLED: [],
};

@Injectable()
export class HarvestsService {
  constructor(private prisma: PrismaService) {}

  // Public view of a farmer: no phone and no personal location
  private readonly harvestInclude = {
    farmer: {
      select: {
        user_id: true,
        user_name: true,
        farming_experience: true,
        about_farm: true,
      },
    },
    crop: true,
    unit: true,
    harvest_status: true,
  };

  private async resolveCropId(
    cropId?: number,
    customCropName?: string,
    unitId?: number,
  ): Promise<number> {
    if (cropId !== undefined) {
      const crop = await this.prisma.crops.findUnique({
        where: { crop_id: cropId },
      });
      if (!crop) {
        throw new BadRequestException('Invalid crop_id');
      }
      return crop.crop_id;
    }

    if (customCropName && customCropName.trim()) {
      const normalized =
        customCropName.trim().charAt(0).toUpperCase() +
        customCropName.trim().slice(1);

      const existing = await this.prisma.crops.findFirst({
        where: {
          crop_name: {
            equals: normalized,
            mode: 'insensitive',
          },
        },
      });

      if (existing) {
        return existing.crop_id;
      }

      if (!unitId) {
        throw new BadRequestException(
          'unit_id is required when creating a custom crop',
        );
      }

      const created = await this.prisma.crops.create({
        data: {
          crop_name: normalized,
          default_unit_id: unitId,
        },
      });
      return created.crop_id;
    }

    throw new BadRequestException(
      'Either crop_id or custom_crop_name must be provided',
    );
  }

  // Adds reserved_quantity and remaining_quantity to each harvest
  private async attachRemaining<
    T extends { harvest_id: number; harvest_quantity: unknown },
  >(harvests: T[]) {
    if (harvests.length === 0) {
      return [];
    }

    const sums = await this.prisma.pre_orders.groupBy({
      by: ['harvest_id'],
      _sum: { pre_order_quantity: true },
      where: {
        harvest_id: { in: harvests.map((h) => h.harvest_id) },
        pre_order_status: {
          pre_order_status_name: { in: ACTIVE_PRE_ORDER_STATUSES },
        },
      },
    });

    const reservedByHarvest = new Map<number, number>(
      sums.map((s) => [s.harvest_id, Number(s._sum.pre_order_quantity ?? 0)]),
    );

    return harvests.map((h) => {
      const reserved = reservedByHarvest.get(h.harvest_id) ?? 0;
      return {
        ...h,
        reserved_quantity: reserved,
        remaining_quantity: Number(
          (Number(h.harvest_quantity) - reserved).toFixed(2),
        ),
      };
    });
  }

  private async reservedFor(harvestId: number): Promise<number> {
    const result = await this.prisma.pre_orders.aggregate({
      _sum: { pre_order_quantity: true },
      where: {
        harvest_id: harvestId,
        pre_order_status: {
          pre_order_status_name: { in: ACTIVE_PRE_ORDER_STATUSES },
        },
      },
    });
    return Number(result._sum.pre_order_quantity ?? 0);
  }

  async create(farmerId: number, dto: CreateHarvestDto) {
    const unit = await this.prisma.units.findUnique({
      where: { unit_id: dto.unit_id },
    });
    if (!unit) {
      throw new BadRequestException('Invalid unit_id');
    }

    const resolvedCropId = await this.resolveCropId(
      dto.crop_id,
      dto.custom_crop_name,
      dto.unit_id,
    );

    // A new harvest always starts as UPCOMING
    const upcoming = await this.prisma.harvest_statuses.findFirst({
      where: {
        harvest_status_name: { equals: 'UPCOMING', mode: 'insensitive' },
      },
    });
    if (!upcoming) {
      throw new BadRequestException('UPCOMING harvest status is not seeded');
    }

    return this.prisma.harvests.create({
      data: {
        farmer_id: farmerId,
        crop_id: resolvedCropId,
        unit_id: dto.unit_id,
        harvest_status_id: upcoming.harvest_status_id,
        harvest_quantity: dto.harvest_quantity,
        harvest_price_per_unit: dto.harvest_price_per_unit,
        harvest_date: new Date(dto.harvest_date),
        harvest_location: dto.harvest_location.trim(),
        harvest_description: dto.harvest_description?.trim(),
        harvest_image_url: dto.harvest_image_url?.trim(),
      },
      include: this.harvestInclude,
    });
  }

  async findAll(filters: HarvestFilters = {}) {
    const harvests = await this.prisma.harvests.findMany({
      where: {
        harvest_status: {
          harvest_status_name: { in: OPEN_HARVEST_STATUSES },
        },
        ...(filters.crop_id !== undefined && { crop_id: filters.crop_id }),
        ...(filters.location?.trim() && {
          harvest_location: {
            contains: filters.location.trim(),
            mode: 'insensitive' as const,
          },
        }),
      },
      include: this.harvestInclude,
      orderBy: { created_at: 'desc' },
    });

    return this.attachRemaining(harvests);
  }

  async findOne(harvestId: number) {
    const harvest = await this.prisma.harvests.findUnique({
      where: { harvest_id: harvestId },
      include: this.harvestInclude,
    });

    if (!harvest) {
      throw new NotFoundException(`Harvest #${harvestId} not found`);
    }

    const [withRemaining] = await this.attachRemaining([harvest]);
    return withRemaining;
  }

  async update(harvestId: number, user: ActiveUser, dto: UpdateHarvestDto) {
    const harvest = await this.findOne(harvestId);

    if (harvest.farmer_id !== user.user_id) {
      throw new ForbiddenException('You can only update your own harvests');
    }

    if (dto.unit_id !== undefined) {
      const unit = await this.prisma.units.findUnique({
        where: { unit_id: dto.unit_id },
      });
      if (!unit) {
        throw new BadRequestException('Invalid unit_id');
      }
    }

    let resolvedCropId: number | undefined;
    if (dto.crop_id !== undefined || dto.custom_crop_name !== undefined) {
      resolvedCropId = await this.resolveCropId(
        dto.crop_id,
        dto.custom_crop_name,
        dto.unit_id ?? harvest.unit_id,
      );
    }

    // Status can only move along the allowed transitions
    let cancelling = false;
    if (dto.harvest_status_id !== undefined) {
      const target = await this.prisma.harvest_statuses.findUnique({
        where: { harvest_status_id: dto.harvest_status_id },
      });
      if (!target) {
        throw new BadRequestException('Invalid harvest_status_id');
      }

      const from = harvest.harvest_status.harvest_status_name.toUpperCase();
      const to = target.harvest_status_name.toUpperCase();
      if (to !== from && !(HARVEST_TRANSITIONS[from] ?? []).includes(to)) {
        throw new BadRequestException(
          `Cannot change harvest status from ${from} to ${to}`,
        );
      }
      cancelling = to === 'CANCELLED' && from !== 'CANCELLED';
    }

    // Quantity cannot go below what is already pre-ordered
    if (dto.harvest_quantity !== undefined) {
      const reserved = await this.reservedFor(harvestId);
      if (Number(dto.harvest_quantity) < reserved) {
        throw new BadRequestException(
          `Quantity cannot be lower than the ${reserved} already pre-ordered`,
        );
      }
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.harvests.update({
        where: { harvest_id: harvestId },
        data: {
          ...(resolvedCropId !== undefined && { crop_id: resolvedCropId }),
          ...(dto.unit_id !== undefined && { unit_id: dto.unit_id }),
          ...(dto.harvest_status_id !== undefined && {
            harvest_status_id: dto.harvest_status_id,
          }),
          ...(dto.harvest_quantity !== undefined && {
            harvest_quantity: dto.harvest_quantity,
          }),
          ...(dto.harvest_price_per_unit !== undefined && {
            harvest_price_per_unit: dto.harvest_price_per_unit,
          }),
          ...(dto.harvest_date !== undefined && {
            harvest_date: new Date(dto.harvest_date),
          }),
          ...(dto.harvest_location !== undefined && {
            harvest_location: dto.harvest_location.trim(),
          }),
          ...(dto.harvest_description !== undefined && {
            harvest_description: dto.harvest_description.trim(),
          }),
          ...(dto.harvest_image_url !== undefined && {
            harvest_image_url: dto.harvest_image_url.trim(),
          }),
        },
        include: this.harvestInclude,
      });

      // Cancelling a harvest also cancels its open pre-orders
      if (cancelling) {
        const cancelledStatus = await tx.pre_order_statuses.findFirst({
          where: {
            pre_order_status_name: { equals: 'CANCELLED', mode: 'insensitive' },
          },
        });
        if (cancelledStatus) {
          await tx.pre_orders.updateMany({
            where: {
              harvest_id: harvestId,
              pre_order_status: {
                pre_order_status_name: { in: ACTIVE_PRE_ORDER_STATUSES },
              },
            },
            data: { pre_order_status_id: cancelledStatus.pre_order_status_id },
          });
        }
      }

      return updated;
    });
  }

  async remove(harvestId: number, user: ActiveUser) {
    const harvest = await this.findOne(harvestId);

    if (harvest.farmer_id !== user.user_id) {
      throw new ForbiddenException('You can only delete your own harvests');
    }

    const preOrderCount = await this.prisma.pre_orders.count({
      where: { harvest_id: harvestId },
    });
    if (preOrderCount > 0) {
      throw new ConflictException(
        'This harvest has pre-orders and cannot be deleted. Cancel it instead.',
      );
    }

    const reviewCount = await this.prisma.reviews.count({
      where: { harvest_id: harvestId },
    });
    if (reviewCount > 0) {
      throw new ConflictException(
        'This harvest has reviews and cannot be deleted.',
      );
    }

    await this.prisma.harvests.delete({
      where: { harvest_id: harvestId },
    });

    return { deleted: true, harvest_id: harvestId };
  }
}