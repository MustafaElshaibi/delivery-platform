/// The order number as people read it out (ADR-0050). Never computed from the id. Isolated so
/// that the `#` stays in front of the digits inside Arabic text.
String orderRef(String orderNumber) => '\u2066#$orderNumber\u2069';
