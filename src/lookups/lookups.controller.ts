import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { LookupsService } from './lookups.service';
import { CreateCropDto } from './dto/create-crop.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';

@ApiTags('Lookups')
@Controller('lookups')
export class LookupsController {
  constructor(private readonly lookupsService: LookupsService) {}

  @Get('crops')
  @ApiOperation({ summary: 'List crops with their default unit' })
  getCrops() {
    return this.lookupsService.getCrops();
  }

  @Post('crops')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('FARMER')
  @ApiOperation({ summary: 'Add a custom crop (FARMER only)' })
  createCrop(@Body() dto: CreateCropDto) {
    return this.lookupsService.createCrop(dto);
  }

  @Get('units')
  @ApiOperation({ summary: 'List measurement units' })
  getUnits() {
    return this.lookupsService.getUnits();
  }

  @Get('roles')
  @ApiOperation({ summary: 'List user roles' })
  getRoles() {
    return this.lookupsService.getRoles();
  }

  @Get('harvest-statuses')
  @ApiOperation({ summary: 'List harvest statuses' })
  getHarvestStatuses() {
    return this.lookupsService.getHarvestStatuses();
  }

  @Get('pre-order-statuses')
  @ApiOperation({ summary: 'List pre-order statuses' })
  getPreOrderStatuses() {
    return this.lookupsService.getPreOrderStatuses();
  }

  @Get('payment-methods')
  @ApiOperation({ summary: 'List payment methods' })
  getPaymentMethods() {
    return this.lookupsService.getPaymentMethods();
  }

  @Get('payment-statuses')
  @ApiOperation({ summary: 'List payment statuses' })
  getPaymentStatuses() {
    return this.lookupsService.getPaymentStatuses();
  }
}