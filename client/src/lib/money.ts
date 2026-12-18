const rupees = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  trailingZeroDisplay: "stripIfInteger", // ₹500, but ₹500.50
});

export const money = (paise: number) => rupees.format(paise / 100);

// For the amount field: 621.50, or 500 without empty decimals.
export const rupeesForInput = (paise: number) =>
  (paise / 100).toFixed(paise % 100 === 0 ? 0 : 2);
