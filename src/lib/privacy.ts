/* 🔒 Privacy rule: ID numbers, MRZ lines, dates of birth, IBAN/BIC, card numbers and the like stay in the FULL TEXT
   only. They never go into titles, the sender, labels, list previews or search snippets. */

const REDACT: [RegExp, string][] = [
  // dates of birth (keep the label, hide the date)
  [/((?:Geburtsdatum|Date of birth|geboren am|geb\.|Geb\.-Datum|born|DOB)\s*[:.]?\s*)\d{1,2}[./-]\d{1,2}[./-]\d{2,4}/gi, "$1••.••.••••"],
  // place of birth
  [/((?:Geburtsort|Place of birth)\s*[:.]?\s*)[^\n,;]{2,40}/gi, "$1••••"],
  // IBAN
  [/\b[A-Z]{2}\d{2}(?: ?[0-9A-Z]{4}){3,7}(?: ?[0-9A-Z]{1,3})?\b/g, "IBAN ••••"],
  // BIC
  [/(BIC:?\s*)[A-Z]{6}[A-Z0-9]{2}(?:[A-Z0-9]{3})?\b/g, "$1••••"],
  // masked and plain card numbers
  [/[#*•X]{4,}\s?\d{4}\b/g, "•••• card"],
  [/\b(?:\d{4}[ -]?){3}\d{4}\b/g, "•••• card"],
  // MRZ lines (passports / ID cards)
  [/[A-Z0-9<]{10,}<[A-Z0-9<]*/g, "••••"],
  // terminal / approval / authorisation numbers on card receipts
  [/((?:Terminal(?:-?ID)?|TID|Genehmigungs-?nr\.?|Approval(?: code)?|Auth(?:orisation|orization)?(?: code)?|AID)\s*[:.]?\s*)[0-9A-Z]{4,}/gi, "$1••••"],
  // ID / passport / tax / social security numbers after their label
  [/((?:Ausweis-?nr\.?|Personalausweis(?:nummer)?|Pass(?:port)?(?:-?nr\.?| ?No\.?| number)|ID(?:-?Nr\.?| No\.?| number)|Steuer-?ID|Steuernummer|Tax ID|Sozialversicherungs-?nr\.?|SV-Nr\.?|Social security(?: no\.?| number)?)\s*[:.]?\s*)[0-9A-Z][0-9A-Z /-]{4,}/gi, "$1••••"],
];

/** For previews and snippets: hide private numbers. The full text itself is never changed. */
export function redact(s: string): string {
  let out = String(s || "");
  for (const [re, to] of REDACT) out = out.replace(re, to);
  return out;
}

/** For titles and the sender: no IBANs, MRZ, or long digit runs. */
export function sanitizeField(s: string): string {
  return String(s || "")
    .replace(/\b[A-Z]{2}\d{2}(?: ?[0-9A-Z]{4}){3,7}(?: ?[0-9A-Z]{1,3})?\b/g, "")
    .replace(/[A-Z0-9<]{10,}<[A-Z0-9<]*/g, "")
    .replace(/\b(?:\d[ -]?){5,}\b/g, "")
    .replace(/\s+([–—-])\s+([–—-])\s+/g, " $1 ")
    .replace(/\s{2,}/g, " ")
    .replace(/^[\s–—-]+|[\s–—-]+$/g, "")
    .trim()
    .slice(0, 120);
}
