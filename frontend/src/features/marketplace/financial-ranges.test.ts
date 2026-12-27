import { describe, expect, it } from "vitest";
import { validateFinancialRanges } from "./financial-ranges";
const empty = {
  minPrice: "",
  maxPrice: "",
  minRevenue: "",
  maxRevenue: "",
  minEbitda: "",
  maxEbitda: "",
};
describe("financial range validation", () => {
  it("accepts blank bounds and equal values without losing decimal precision", () => {
    expect(validateFinancialRanges(empty)).toEqual({});
    expect(
      validateFinancialRanges({
        ...empty,
        minPrice: "9999999999999999.99",
        maxPrice: "9999999999999999.99",
      }),
    ).toEqual({});
    expect(
      validateFinancialRanges({
        ...empty,
        minPrice: "9999999999999999.99",
        maxPrice: "9999999999999999.98",
      }),
    ).toHaveProperty("maxPrice");
  });
  it("identifies each invalid field and both sides of reversed ranges", () => {
    expect(
      validateFinancialRanges({
        ...empty,
        minRevenue: "-1",
        minEbitda: "8.01",
        maxEbitda: "8",
      }),
    ).toEqual({
      minRevenue: expect.any(String),
      minEbitda: expect.any(String),
      maxEbitda: expect.any(String),
    });
  });
  it("rejects exponent notation and excess precision before comparing values", () => {
    expect(
      validateFinancialRanges({ ...empty, minPrice: "1e5", maxPrice: "1.001" }),
    ).toEqual({ minPrice: expect.any(String), maxPrice: expect.any(String) });
  });
});
