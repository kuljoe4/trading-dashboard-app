import { IsObject, IsOptional } from 'class-validator';

export class UpdateUiPreferencesDto {
  @IsOptional()
  @IsObject({ message: 'config_section_order must be an object mapping tab IDs to section ID arrays' })
  config_section_order?: Record<string, string[]>;
}
