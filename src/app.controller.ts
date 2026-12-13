import { Controller, Get } from '@nestjs/common';

@Controller()
export class AppController {
  @Get()
  getHealth() {
    return { name: 'PreOrderAni API', status: 'ok' };
  }
}