import { MigrationInterface, QueryRunner } from 'typeorm';

export class OptimizeLogAndTradeIndexes2026121600000 implements MigrationInterface {
  name = 'OptimizeLogAndTradeIndexes2026121600000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // 1. Add composite index on log("sessionId", "ts") so session log fetches use an index-only/ordered scan
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_LOG_SESSION_TS" ON "log" ("sessionId", "ts")`,
    );

    // 2. Safely drop redundant single-column non-unique indexes strictly covered by composite leftmost prefixes:
    //    - log("sessionId") covered by IDX_LOG_SESSION_TS ("sessionId", "ts")
    //    - trade_entity("status") covered by ("status", "exit_ts")
    //    - trade_entity("sessionId") covered by ("sessionId", "status") / ("sessionId", "status", "exit_ts")
    await queryRunner.query(`
      DO $$
      DECLARE
        idx_rec RECORD;
      BEGIN
        FOR idx_rec IN
          SELECT
            ns.nspname AS schema_name,
            ic.relname AS index_name
          FROM pg_index ix
          JOIN pg_class tc ON tc.oid = ix.indrelid
          JOIN pg_class ic ON ic.oid = ix.indexrelid
          JOIN pg_namespace ns ON ns.oid = tc.relnamespace
          JOIN pg_attribute a ON a.attrelid = tc.oid AND a.attnum = ix.indkey[0]
          WHERE ns.nspname = current_schema()
            AND ix.indisprimary = false
            AND ix.indisunique = false
            AND ix.indnatts = 1
            AND ix.indpred IS NULL
            AND ix.indexprs IS NULL
            AND (
              (tc.relname = 'log' AND a.attname = 'sessionId')
              OR (tc.relname = 'trade_entity' AND a.attname IN ('status', 'sessionId'))
            )
        LOOP
          EXECUTE format('DROP INDEX IF EXISTS %I.%I', idx_rec.schema_name, idx_rec.index_name);
        END LOOP;
      END
      $$;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_LOG_SESSION_TS"`);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_LOG_SESSION_ID" ON "log" ("sessionId")`);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_TRADE_ENTITY_STATUS" ON "trade_entity" ("status")`);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_TRADE_ENTITY_SESSION_ID" ON "trade_entity" ("sessionId")`);
  }
}
