import "reflect-metadata";
import { DataSource } from "typeorm";
import { buildDataSourceOptions } from "./database.config";

// Data source for the TypeORM CLI (pnpm migration:* scripts). Runs from the compiled
// dist/ output, so no ts-node is needed. Reads apps/backend/.env when present.
try {
  process.loadEnvFile(".env");
} catch {
  // no .env — rely on the process environment (CI, containers)
}

export default new DataSource(
  buildDataSourceOptions((key, fallback) => process.env[key] ?? fallback),
);
