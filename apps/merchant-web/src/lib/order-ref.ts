/** The order number as people read it out (ADR-0050). Never computed from the id. */
export const orderRef = (orderNumber: string) => `#${orderNumber}`;
