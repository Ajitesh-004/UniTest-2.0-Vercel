import { MASTERY_CONFIG } from "@/config";
import type {
  AdaptiveTargetConcept,
  BloomLevel,
  ConceptMasteryRecord,
  DifficultyLevel,
  ExtractedConcept,
  MasteryStatus,
  QuestionEvaluation,
  RecommendedAction,
} from "@/lib/schemas";

/**
 * Deterministic, bounded, explainable Mastery Scoring & Adaptive Targeting Engine.
 *
 * Key Guarantees:
 * 1. Unassessed concepts explicitly carry `status: "unassessed"` and `masteryScore: null`
 *    so they are never conflated with 0% low-mastery concepts.
 * 2. All assessed mastery scores are strictly bounded in [0, 100].
 * 3. Combines item marks ratio, difficulty weight, and Bloom cognitive complexity weight.
 * 4. Applies single-item confidence damping (0.88) on initial single-question evidence and
 *    recency-weighted updates (65% new evidence / 35% historical) on follow-up attempts.
 * 5. Computes next-step adaptive targets (concept priority, difficulty shift, Bloom shift).
 */

const BLOOM_ORDER: readonly BloomLevel[] = [
  "remember",
  "understand",
  "apply",
  "analyze",
  "evaluate",
  "create",
];

function clampScore(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function classifyMasteryStatus(score: number | null): MasteryStatus {
  if (score === null || score === undefined) return "unassessed";
  const bounded = clampScore(score);
  if (bounded <= MASTERY_CONFIG.thresholds.criticalMax) return "critical";
  if (bounded <= MASTERY_CONFIG.thresholds.developingMax) return "developing";
  if (bounded <= MASTERY_CONFIG.thresholds.proficientMax) return "proficient";
  return "mastered";
}

export function determineRecommendedAction(status: MasteryStatus): RecommendedAction {
  switch (status) {
    case "critical":
      return "revise";
    case "developing":
    case "unassessed":
      return "practice";
    case "proficient":
      return "practice";
    case "mastered":
      return "advance";
  }
}

function normalizeConceptKey(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, " ");
}

function pickHigherBloom(
  a?: BloomLevel | null,
  b?: BloomLevel | null
): BloomLevel | null {
  if (!a && !b) return null;
  if (!a) return b ?? null;
  if (!b) return a;
  return BLOOM_ORDER.indexOf(b) >= BLOOM_ORDER.indexOf(a) ? b : a;
}

/**
 * Initializes `unassessed` mastery records for newly extracted concepts without overwriting
 * existing assessed records.
 */
export function registerExtractedConcepts(params: {
  existingProfile: ConceptMasteryRecord[];
  extractedConcepts: ExtractedConcept[];
  subject: string;
}): ConceptMasteryRecord[] {
  const map = new Map<string, ConceptMasteryRecord>();
  for (const record of params.existingProfile) {
    map.set(normalizeConceptKey(record.concept), { ...record });
  }

  for (const c of params.extractedConcepts) {
    const key = normalizeConceptKey(c.name);
    if (!map.has(key)) {
      map.set(key, {
        concept: c.name.trim(),
        topic: c.topic.trim() || params.subject,
        subject: params.subject,
        status: "unassessed",
        masteryScore: null,
        previousScore: null,
        delta: null,
        questionsAttempted: 0,
        highestBloomDemonstrated: null,
        misconceptions: [],
        recommendedAction: "practice",
        explanation: "Concept identified in learning material; not yet assessed.",
        lastAssessedAt: null,
        history: [],
      });
    }
  }

  return Array.from(map.values());
}

export interface MasteryUpdateOutput {
  updatedProfile: ConceptMasteryRecord[];
  conceptDeltas: {
    concept: string;
    topic: string;
    before: number | null;
    after: number;
    status: MasteryStatus;
  }[];
  overallDecision: RecommendedAction;
  overallDecisionRationale: string;
}

/**
 * Updates the learner's mastery profile from actual question evaluations.
 */
export function updateMasteryProfileFromEvaluations(params: {
  existingProfile: ConceptMasteryRecord[];
  extractedConcepts?: ExtractedConcept[];
  evaluations: QuestionEvaluation[];
  assessmentId: string;
  assessmentTitle: string;
  subject: string;
  timestamp?: string;
}): MasteryUpdateOutput {
  const now = params.timestamp ?? new Date().toISOString();

  const seeded = registerExtractedConcepts({
    existingProfile: params.existingProfile,
    extractedConcepts: params.extractedConcepts ?? [],
    subject: params.subject,
  });

  const profileMap = new Map<string, ConceptMasteryRecord>();
  for (const item of seeded) {
    profileMap.set(normalizeConceptKey(item.concept), {
      ...item,
      misconceptions: [...item.misconceptions],
      history: [...item.history],
    });
  }

  // Group evaluations by normalized concept key
  const grouped = new Map<string, QuestionEvaluation[]>();
  for (const ev of params.evaluations) {
    const key = normalizeConceptKey(ev.relevantConcept);
    const list = grouped.get(key) ?? [];
    list.push(ev);
    grouped.set(key, list);
  }

  const conceptDeltas: MasteryUpdateOutput["conceptDeltas"] = [];

  for (const [key, evList] of grouped.entries()) {
    const sample = evList[0]!;
    const existing = profileMap.get(key);
    const prevScore = existing?.masteryScore ?? null;

    let weightedEarned = 0;
    let weightedPossible = 0;
    let highComplexitySuccess = false;
    let highestBloomThisSession: BloomLevel | null = existing?.highestBloomDemonstrated ?? null;
    const newMisconceptions = new Set<string>(existing?.misconceptions ?? []);

    for (const ev of evList) {
      const ratio = ev.maxMarks > 0 ? Math.max(0, Math.min(1, ev.marksAwarded / ev.maxMarks)) : 0;
      const diffWeight = MASTERY_CONFIG.difficultyWeights[ev.difficulty] ?? 1.0;
      const bloomWeight = MASTERY_CONFIG.bloomWeights[ev.bloomLevel] ?? 1.0;
      const itemWeight = ev.maxMarks * diffWeight * bloomWeight;

      weightedEarned += ratio * itemWeight;
      weightedPossible += itemWeight;

      if (ratio >= 0.7) {
        highestBloomThisSession = pickHigherBloom(highestBloomThisSession, ev.bloomLevel);
      }

      const isHigherBloom = BLOOM_ORDER.indexOf(ev.bloomLevel) >= BLOOM_ORDER.indexOf("analyze");
      if (ratio >= 0.8 && (ev.difficulty === "hard" || isHigherBloom)) {
        highComplexitySuccess = true;
      }

      if (ev.identifiedMisconception && ev.identifiedMisconception.trim().length > 0) {
        newMisconceptions.add(ev.identifiedMisconception.trim());
      }
      // If learner answered 100% correctly on a follow-up item for this concept, prune resolved older misconceptions when full mastery is shown
      if (ratio === 1 && evList.every((x) => x.marksAwarded >= x.maxMarks * 0.85)) {
        // Keep most recent 1 if any, clear stale resolved misconceptions when high performance achieved
        if (!ev.identifiedMisconception) {
          newMisconceptions.clear();
        }
      }
    }

    const sessionEvidence =
      weightedPossible > 0 ? (weightedEarned / weightedPossible) * 100 : 0;

    let nextScore: number;
    let explanation: string;

    if (prevScore === null) {
      const damping =
        evList.length === 1 ? MASTERY_CONFIG.singleItemConfidenceFactor : 1.0;
      nextScore = clampScore(sessionEvidence * damping);
      explanation =
        evList.length === 1
          ? `Initial diagnostic evidence (${Math.round(sessionEvidence)}% raw accuracy across 1 item, confidence-calibrated to ${nextScore}%).`
          : `Initial diagnostic evidence (${nextScore}% weighted accuracy across ${evList.length} items).`;
    } else {
      const bonus = highComplexitySuccess ? MASTERY_CONFIG.progressionBonus : 0;
      nextScore = clampScore(
        MASTERY_CONFIG.historicalWeight * prevScore +
          MASTERY_CONFIG.recencyWeight * sessionEvidence +
          bonus
      );
      const diff = nextScore - prevScore;
      const sign = diff >= 0 ? `+${diff}` : `${diff}`;
      explanation = `Updated from ${prevScore}% to ${nextScore}% (${sign}%) combining prior mastery with ${Math.round(
        sessionEvidence
      )}% session performance across ${evList.length} item(s)${
        bonus > 0 ? " (+4% higher-order complexity bonus)" : ""
      }.`;
    }

    const status = classifyMasteryStatus(nextScore);
    const recommendedAction = determineRecommendedAction(status);
    const totalAttempted = (existing?.questionsAttempted ?? 0) + evList.length;

    const updatedRecord: ConceptMasteryRecord = {
      concept: existing?.concept ?? sample.relevantConcept.trim(),
      topic: existing?.topic ?? sample.topic.trim(),
      subject: existing?.subject ?? params.subject,
      status,
      masteryScore: nextScore,
      previousScore: prevScore,
      delta: prevScore !== null ? nextScore - prevScore : null,
      questionsAttempted: totalAttempted,
      highestBloomDemonstrated: highestBloomThisSession,
      misconceptions: Array.from(newMisconceptions).slice(0, 5),
      recommendedAction,
      explanation,
      lastAssessedAt: now,
      history: [
        ...(existing?.history ?? []),
        {
          timestamp: now,
          score: nextScore,
          assessmentId: params.assessmentId,
          assessmentTitle: params.assessmentTitle,
        },
      ].slice(-12),
    };

    profileMap.set(key, updatedRecord);
    conceptDeltas.push({
      concept: updatedRecord.concept,
      topic: updatedRecord.topic,
      before: prevScore,
      after: nextScore,
      status,
    });
  }

  const updatedProfile = Array.from(profileMap.values());

  // Compute overall learner recommendation from session & profile state
  const criticalCount = conceptDeltas.filter((c) => c.status === "critical").length;
  const developingCount = conceptDeltas.filter((c) => c.status === "developing").length;
  const masteredOrProficientCount = conceptDeltas.filter(
    (c) => c.status === "mastered" || c.status === "proficient"
  ).length;

  let overallDecision: RecommendedAction;
  let overallDecisionRationale: string;

  if (criticalCount > 0) {
    overallDecision = "revise";
    overallDecisionRationale = `${criticalCount} concept(s) showed foundational knowledge gaps (<40% mastery). Review the targeted revision notes before attempting a scaffolded follow-up practice set.`;
  } else if (developingCount > 0) {
    overallDecision = "practice";
    overallDecisionRationale = `You have a working foundation, with ${developingCount} concept(s) in the developing band (40–64%). Targeted adaptive practice at Apply/Analyze complexity will solidify mastery.`;
  } else if (
    masteredOrProficientCount > 0 &&
    conceptDeltas.every((c) => c.after >= 85)
  ) {
    overallDecision = "advance";
    overallDecisionRationale = `Strong mastery demonstrated across all assessed concepts (≥85%). You are ready to advance to higher-order synthesis, evaluation, or the next module.`;
  } else {
    overallDecision = "practice";
    overallDecisionRationale = `Good proficiency achieved across assessed concepts. Complete a higher-complexity verification set (Analyze/Evaluate) to lock in full mastery.`;
  }

  return {
    updatedProfile,
    conceptDeltas,
    overallDecision,
    overallDecisionRationale,
  };
}

/**
 * Deterministically selects and configures the highest-priority target concepts,
 * difficulty levels, and Bloom cognitive targets for an adaptive follow-up assessment.
 */
export function buildAdaptiveTargets(
  profile: ConceptMasteryRecord[],
  maxTargets = 5
): AdaptiveTargetConcept[] {
  const priorityScore = (r: ConceptMasteryRecord): number => {
    switch (r.status) {
      case "critical":
        return 400 - (r.masteryScore ?? 0);
      case "developing":
        return 300 - (r.masteryScore ?? 50);
      case "unassessed":
        return 220;
      case "proficient":
        return 150 - (r.masteryScore ?? 75);
      case "mastered":
        return 50 - (r.masteryScore ?? 90) * 0.2;
    }
  };

  const sorted = [...profile].sort((a, b) => priorityScore(b) - priorityScore(a));
  const selected = sorted.slice(0, maxTargets);

  return selected.map((r): AdaptiveTargetConcept => {
    let targetDifficulty: DifficultyLevel = "medium";
    let targetBloom: BloomLevel = "apply";

    if (r.status === "critical") {
      // Rebuild core comprehension without overwhelming, then apply
      targetDifficulty = (r.masteryScore ?? 0) < 20 ? "easy" : "medium";
      targetBloom = (r.masteryScore ?? 0) < 20 ? "understand" : "apply";
    } else if (r.status === "developing" || r.status === "unassessed") {
      targetDifficulty = "medium";
      targetBloom = "apply";
    } else if (r.status === "proficient") {
      targetDifficulty = "hard";
      targetBloom = "analyze";
    } else {
      targetDifficulty = "hard";
      targetBloom = "evaluate";
    }

    return {
      concept: r.concept,
      topic: r.topic,
      currentScore: r.masteryScore,
      status: r.status,
      priorMisconceptions: r.misconceptions,
      targetDifficulty,
      targetBloom,
    };
  });
}
