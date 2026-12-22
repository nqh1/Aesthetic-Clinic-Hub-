/** Saudi VAT (15%). Clinic prices are VAT-inclusive; this is the VAT share contained in a price. */
export const VAT_RATE = 0.15;

export const includedVat = (price, rate = VAT_RATE) => Math.round((price * rate) / (1 + rate));
