import type { Question } from "@/lib/schemas";

export function normalizeOptionText(text: string): string {
  return text.trim().replace(/\s+/g, " ").toLowerCase();
}

export function splitOptionLabel(text: string): { index: number; text: string } | undefined {
  const match = /^(?:\(([a-z])\)|([a-z])[.)])\s*(.*)$/i.exec(text.trim());
  const letter = match?.[1] ?? match?.[2];
  if (!letter) return undefined;
  return { index: letter.toUpperCase().charCodeAt(0) - 65, text: match?.[3] ?? "" };
}

// Literal option text takes precedence over legacy letters and letter-prefixed values.
export function resolveMcqOptionIndex(
  options: readonly string[],
  answer: string,
  allowLetter = true
): number {
  const normalized = normalizeOptionText(answer);
  if (!normalized) return -1;
  const exact = options.findIndex(option => normalizeOptionText(option) === normalized);
  if (exact >= 0) {
    const duplicate = options.some((option, index) =>
      index > exact && normalizeOptionText(option) === normalized
    );
    return duplicate ? -1 : exact;
  }

  // Older papers can store the display labels inside their option text.
  const bodies = options.map((option, index) => {
    const label = splitOptionLabel(option);
    return normalizeOptionText(label?.index === index ? label.text : option);
  });
  const bodyIndex = bodies.indexOf(normalized);
  if (bodyIndex >= 0) return bodies.lastIndexOf(normalized) === bodyIndex ? bodyIndex : -1;

  if (!allowLetter) return -1;
  const label = splitOptionLabel(answer);
  const bareLetter = /^[a-z]$/i.test(normalized) ? normalized.charCodeAt(0) - 97 : -1;
  const index = label?.index ?? bareLetter;
  const body = normalizeOptionText(label?.text ?? "");
  if (index < 0 || !bodies[index] || (body && bodies[index] !== body)) return -1;
  return index;
}

export function hasDistinctMcqOptions(options: readonly string[]): boolean {
  const values = options.map(normalizeOptionText);
  return values.length >= 2 && values.every(Boolean) && new Set(values).size === values.length;
}

export function hasMcqPositionReferences(question: Pick<Question,
  "options" | "questionText" | "expectedAnswer" | "explanation" | "rubric"
>): boolean {
  const fields = [
    ...question.options, question.questionText, question.expectedAnswer, question.explanation,
    ...question.rubric.flatMap(row => [row.criterion, row.description]),
  ];
  return /^[a-z]$/i.test(question.expectedAnswer.trim()) || fields.some(text =>
    /\b(?:all|none|both|neither|any|some|one|two|three|four)\s+(?:of\s+)?(?:the\s+)?(?:above|below|preceding|following)\b/i.test(text) ||
    /\b(?:above|below|preceding|following|previous|next|first|second|third|fourth|fifth|last|final)\s+(?:options?|choices?|answers?|items?|ones?)\b/i.test(text) ||
    /\b(?:options?|choices?|answers?)\s+(?:(?:(?:listed|immediately)\s+)?(?:above|below)|[(\[]?(?:[a-z]|\d+)\b)/i.test(text) ||
    /\b(?:both|either|neither)\s*\(?[a-z]\s*\)?\s+(?:and|or|nor)\s*\(?[a-z]\b/i.test(text) ||
    /\b[A-Z]\s*\)?\s+(?:and|or|nor)\s*\(?[A-Z]\b/.test(text) ||
    /\b[A-Z]\s*[.)]?\s+(?:is|are|would be)\s+(?:the\s+)?(?:correct|incorrect|right|wrong)\b/.test(text) ||
    /\b(?:answer|choice|option)(?:\s+is\s+|:\s*)\(?[a-z]\)?\s*(?:[.,:;!?]|$)/i.test(text) ||
    /^[A-Z](?:[,.]\s+|\s+)because\b/.test(text) ||
    Boolean(splitOptionLabel(text))
  );
}

export function validateEditedMcq(original: Question, draft: Question):
  { question: Question } | { error: string } {
  const options = draft.options.map(option => option.trim());
  if (!hasDistinctMcqOptions(options)) {
    return { error: "Enter at least two distinct, non-empty options." };
  }

  // The editor can resume an old draft with a letter-based key after the options have moved.
  const unchangedKey = draft.correctAnswer === original.correctAnswer;
  const originalIndex = resolveMcqOptionIndex(original.options, original.correctAnswer);
  const originalText = unchangedKey ? original.options[originalIndex] : undefined;
  const index = resolveMcqOptionIndex(options, originalText ?? draft.correctAnswer, !unchangedKey || !originalText);
  const correctAnswer = options[index];
  if (correctAnswer === undefined) {
    return { error: "Set the correct answer to one of the current options." };
  }

  const originalValues = original.options.map(normalizeOptionText);
  const draftValues = options.map(normalizeOptionText);
  const sharedOriginal = originalValues.filter(value => draftValues.includes(value));
  const sharedDraft = draftValues.filter(value => originalValues.includes(value));
  const positionsChanged = sharedOriginal.some((value, i) => value !== sharedDraft[i]) ||
    sharedOriginal.some(value => originalValues.indexOf(value) !== draftValues.indexOf(value));
  if (positionsChanged && hasMcqPositionReferences(draft)) {
    return { error: "Replace the option-position references before moving answer options." };
  }

  return { question: { ...draft, options, correctAnswer } };
}
