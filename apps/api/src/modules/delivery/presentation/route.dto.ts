import { ApiProperty } from '@nestjs/swagger';
import { PointDto } from './point.dto.js';

export class RouteStepDto {
  @ApiProperty({ example: 'turn', description: 'What to do at this point, in the words of OSRM' })
  maneuver!: string;
  @ApiProperty({ type: String, nullable: true, example: 'slight right' }) modifier!: string | null;
  @ApiProperty({ type: String, nullable: true }) street!: string | null;
  @ApiProperty({ type: PointDto }) at!: PointDto;
  @ApiProperty({ type: 'integer', description: 'Metres from here to the next step' })
  meters!: number;
  @ApiProperty({ type: 'integer' }) seconds!: number;
}

export class RouteLineDto {
  @ApiProperty({
    type: 'integer',
    description: 'Along the roads; for guidance only, no fee or pay uses it (D-020)',
  })
  distanceMeters!: number;
  @ApiProperty({
    type: 'integer',
    nullable: true,
    description: 'Estimate without traffic; null for a courier on foot or on a bicycle',
  })
  durationSeconds!: number | null;
  @ApiProperty({ description: 'Encoded polyline, precision 5' }) polyline!: string;
  @ApiProperty({ description: 'Must be shown with the route' }) attribution!: string;
}

export class RoadRouteDto extends RouteLineDto {
  @ApiProperty({ type: RouteStepDto, isArray: true }) steps!: RouteStepDto[];
}
