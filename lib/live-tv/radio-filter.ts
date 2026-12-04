import type { RawM3uEntry } from "@/lib/live-tv/types";

const AUDIO_STREAM_EXTENSION_PATTERN =
  /\.(mp3|aac|aacp|ogg|oga|opus|flac|wav|m4a|pls)(\?.*)?$/i;
const SHOUTCAST_STREAM_PATTERN = /\/;(?:stream\b)?/i;
const RADIO_GROUP_PATTERN = /\b(radios?|emisoras?|fm|am)\b/i;
const RADIO_NAME_FREQUENCY_PATTERN =
  /\b(?:\d{2,3}(?:[.,]\d)?\s*(?:fm|am)|(?:fm|am)\s*\d{2,4}(?:[.,]\d)?)\b/i;
const RADIO_NAME_KEYWORD_PATTERN = /\b(radios?|emisoras?|fm)\b/i;
const TV_EXPLICIT_PATTERN = /\b(tv|televisi[oó]n)\b/i;

function isAudioOnlyUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (AUDIO_STREAM_EXTENSION_PATTERN.test(parsed.pathname)) return true;
    if (SHOUTCAST_STREAM_PATTERN.test(parsed.pathname)) return true;
    return false;
  } catch {
    return AUDIO_STREAM_EXTENSION_PATTERN.test(rawUrl);
  }
}

function hasRadioAttribute(attributes: Record<string, string>): boolean {
  const radioFlag = (attributes.radio ?? "").trim().toLowerCase();
  if (radioFlag === "true" || radioFlag === "1" || radioFlag === "yes") {
    return true;
  }
  const typeAttr = (attributes.type ?? attributes["channel-type"] ?? "").trim().toLowerCase();
  return typeAttr === "radio";
}

export function isRadioEntry(entry: RawM3uEntry): boolean {
  if (hasRadioAttribute(entry.rawExtinfAttributes)) return true;
  if (isAudioOnlyUrl(entry.url)) return true;

  const group = entry.group.trim();
  if (group && RADIO_GROUP_PATTERN.test(group) && !TV_EXPLICIT_PATTERN.test(group)) {
    return true;
  }

  const name = entry.name.trim();
  if (!name) return false;
  if (TV_EXPLICIT_PATTERN.test(name)) return false;

  if (RADIO_NAME_FREQUENCY_PATTERN.test(name)) return true;
  if (RADIO_NAME_KEYWORD_PATTERN.test(name)) return true;

  return false;
}

export interface RadioFilterResult {
  entries: RawM3uEntry[];
  radioSkipped: number;
}

export function filterOutRadioEntries(entries: RawM3uEntry[]): RadioFilterResult {
  const tvEntries: RawM3uEntry[] = [];
  let radioSkipped = 0;

  for (const entry of entries) {
    if (isRadioEntry(entry)) {
      radioSkipped += 1;
      continue;
    }
    tvEntries.push(entry);
  }

  return { entries: tvEntries, radioSkipped };
}
