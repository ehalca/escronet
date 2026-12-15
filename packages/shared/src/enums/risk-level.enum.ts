export enum RiskLevel {
  LOWEST = "lowest",
  LOW = "low",
  MEDIUM = "medium",
  HIGH = "high",
  HIGHEST = "highest",
}

/** Ascending severity. A call's risk level only moves up this list. */
export const RISK_LEVEL_ORDER: readonly RiskLevel[] = [
  RiskLevel.LOWEST,
  RiskLevel.LOW,
  RiskLevel.MEDIUM,
  RiskLevel.HIGH,
  RiskLevel.HIGHEST,
];

/** Severity rank of a risk level (higher = more severe); -1 if unknown. */
export function riskLevelRank(level: string): number {
  return RISK_LEVEL_ORDER.indexOf(level as RiskLevel);
}
