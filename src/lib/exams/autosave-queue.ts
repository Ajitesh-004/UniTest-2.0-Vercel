import type { ExamAnswer } from "./student-contracts";

export function sameExamAnswer(a: ExamAnswer | undefined, b: ExamAnswer) {
  if (!a || a.kind !== b.kind) return !a && b.kind === "blank";
  if (a.kind === "option" && b.kind === "option") return a.optionId === b.optionId;
  if (a.kind === "text" && b.kind === "text") return a.text === b.text;
  return a.kind === "blank";
}

export class ExamSaveQueue {
  readonly saved: Map<string, ExamAnswer>;
  readonly dirty = new Map<string, ExamAnswer>();
  private tail: Promise<unknown> = Promise.resolve();
  private writing = new Set<string>();
  private unconfirmed: { question: string; answer: ExamAnswer } | null = null;

  constructor(public revision: number, initial: { questionId: string; answer: ExamAnswer }[]) {
    this.saved = new Map(initial.map(item => [item.questionId, item.answer]));
  }

  edit(question: string, answer: ExamAnswer) {
    if (!this.writing.has(question) && this.unconfirmed?.question !== question && sameExamAnswer(this.saved.get(question), answer)) this.dirty.delete(question);
    else this.dirty.set(question, answer);
  }

  serialize<T>(operation: () => Promise<T>) {
    const result = this.tail.then(operation);
    this.tail = result.catch(() => {});
    return result;
  }

  flush(write: (question: string, answer: ExamAnswer, revision: number) => Promise<number | undefined>) {
    return this.serialize(async () => {
      if (this.unconfirmed) {
        const { question, answer } = this.unconfirmed;
        const revision = await write(question, answer, this.revision);
        if (revision === undefined) return;
        this.revision = revision;
        this.saved.set(question, answer);
        if (this.dirty.get(question) === answer) this.dirty.delete(question);
        this.unconfirmed = null;
      }
      while (this.dirty.size) {
        const question = this.dirty.keys().next().value!;
        const answer = this.dirty.get(question);
        if (!answer) continue;
        this.writing.add(question);
        try {
          if (!sameExamAnswer(this.saved.get(question), answer)) {
            let revision;
            try { revision = await write(question, answer, this.revision); }
            catch (error) {
              this.unconfirmed = { question, answer };
              throw error;
            }
            if (revision === undefined) return;
            this.revision = revision;
            this.saved.set(question, answer);
          }
          if (this.dirty.get(question) === answer) this.dirty.delete(question);
        } finally {
          this.writing.delete(question);
        }
      }
    });
  }
}
