import { MigrationInterface, QueryRunner } from "typeorm";

export class AddExcursionTimingToTrade2026120100000 implements MigrationInterface {
  name = 'AddExcursionTimingToTrade2026120100000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "trade_entity" ADD COLUMN IF NOT EXISTS "time_to_mae_ms" bigint`);
    await queryRunner.query(`ALTER TABLE "trade_entity" ADD COLUMN IF NOT EXISTS "time_to_mfe_ms" bigint`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "trade_entity" DROP COLUMN IF EXISTS "time_to_mfe_ms"`);
    await queryRunner.query(`ALTER TABLE "trade_entity" DROP COLUMN IF EXISTS "time_to_mae_ms"`);
  }
}
