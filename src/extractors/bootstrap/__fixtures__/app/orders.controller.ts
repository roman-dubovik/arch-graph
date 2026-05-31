import { Controller, Get, Version } from './_nest';
@Controller('orders')
export class OrdersController {
    @Version('1') @Get(':id') findOne() { return null; }
    @Version('1') @Get('me') findMine() { return null; }
}
