export function effectiveDeliveryFee(
  overrideMinor: number | null | undefined,
  groupFeeMinor: number | null | undefined,
) {
  return overrideMinor ?? groupFeeMinor ?? null;
}
