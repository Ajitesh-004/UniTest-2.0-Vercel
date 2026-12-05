import { resolveMcqOptionIndex, splitOptionLabel } from "./mcq";

export function mcqOptionLetter(index: number): string {
  let letter = "";
  for (let position = index + 1; position > 0; position = Math.floor((position - 1) / 26)) {
    letter = String.fromCharCode(65 + (position - 1) % 26) + letter;
  }
  return letter;
}

export function mcqOptionText(option: string, index: number): string {
  const label = splitOptionLabel(option);
  return label?.index === index && label.text.trim() ? label.text.trim() : option.trim();
}

export function formatMcqOption(option: string, index: number): string {
  return `${mcqOptionLetter(index)}. ${mcqOptionText(option, index)}`;
}

export function getMcqAnswerDisplay(options: readonly string[] | null | undefined, answer: string | null | undefined) {
  const raw = answer?.trim() ?? "";
  const index = resolveMcqOptionIndex(options ?? [], raw);
  const option = options?.[index];
  if (option !== undefined) return { index, label: formatMcqOption(option, index) };

  // A stale key can still contain useful answer text. Its letter has no verified position.
  const text = splitOptionLabel(raw)?.text.trim() ?? (/^[a-z]$/i.test(raw) ? "" : raw);
  return { index, label: text ? `${text} (option unavailable)` : "Option unavailable" };
}
