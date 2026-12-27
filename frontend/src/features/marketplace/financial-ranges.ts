export const financialRangeFields = [
  "minPrice",
  "maxPrice",
  "minRevenue",
  "maxRevenue",
  "minEbitda",
  "maxEbitda",
] as const;
export type FinancialField = (typeof financialRangeFields)[number];
export type FinancialErrors = Partial<Record<FinancialField, string>>;
const cents = (value: string) => {
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole + fraction.padEnd(2, "0"));
};
export function validateFinancialRanges(
  draft: Record<FinancialField, string>,
): FinancialErrors {
  const errors: FinancialErrors = {};
  for (const key of financialRangeFields) {
    if (draft[key] && !/^\d{1,16}(\.\d{1,2})?$/.test(draft[key]))
      errors[key] =
        "Enter a non-negative amount with up to two decimal places.";
  }
  for (const [minimum, maximum] of [
    ["minPrice", "maxPrice"],
    ["minRevenue", "maxRevenue"],
    ["minEbitda", "maxEbitda"],
  ] as const) {
    if (
      !errors[minimum] &&
      !errors[maximum] &&
      draft[minimum] &&
      draft[maximum] &&
      cents(draft[minimum]) > cents(draft[maximum])
    ) {
      errors[minimum] = "Minimum must be less than or equal to maximum.";
      errors[maximum] = "Maximum must be greater than or equal to minimum.";
    }
  }
  return errors;
}
