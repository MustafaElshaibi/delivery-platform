/// Converts Arabic-Indic (٠–٩) and Eastern Arabic/Persian (۰–۹) digits to ASCII.
///
/// Arabic keyboards type these even in number fields, while the API accepts ASCII digits only
/// (the OTP rule is `^\d{6}$`), so phone numbers and codes pass through here before sending.
String toAsciiDigits(String input) {
  final out = StringBuffer();
  for (final rune in input.runes) {
    if (rune >= 0x0660 && rune <= 0x0669) {
      out.writeCharCode(0x30 + rune - 0x0660);
    } else if (rune >= 0x06F0 && rune <= 0x06F9) {
      out.writeCharCode(0x30 + rune - 0x06F0);
    } else {
      out.writeCharCode(rune);
    }
  }
  return out.toString();
}

/// A phone number as the user typed it, ready for the API: ASCII digits, no spaces or dashes.
/// The server parses and validates it (national format defaults to the launch country).
String normalizePhoneInput(String input) =>
    toAsciiDigits(input).replaceAll(RegExp(r'[\s\-()]'), '');
