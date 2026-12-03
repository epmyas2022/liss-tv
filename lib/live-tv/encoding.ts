const MOJIBAKE_PATTERN = /Ã[\x80-\xBF]|Â[\x80-\xBF]/;
const DEFAULT_GROUP_TITLE = "General";

export function repairMojibake(input: string): string {
  if (!input || !MOJIBAKE_PATTERN.test(input)) {
    return input;
  }

  try {
    const decoded = Buffer.from(input, "latin1").toString("utf8");
    if (decoded.includes("\uFFFD")) {
      return input;
    }
    return decoded;
  } catch {
    return input;
  }
}

export function normalizeGroupTitle(group?: string): string {
  if (!group) {
    return DEFAULT_GROUP_TITLE;
  }

  const repaired = repairMojibake(group).trim();
  if (!repaired || repaired === "-") {
    return DEFAULT_GROUP_TITLE;
  }

  return repaired;
}
