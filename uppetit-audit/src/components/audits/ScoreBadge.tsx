import { Badge } from '@/components/ui';
import { auditThresholds } from '@/lib/auditThresholds';

export function ScoreBadge({ audit }: { audit: { score: number; maxScore: number | null; fullMaxScore?: number | null; checklist?: { redThreshold?: number; yellowThreshold?: number } | null } }) {
  if (audit.maxScore === 0) return <Badge>Без оценки</Badge>;
  if (audit.maxScore === null) return <Badge>Исторический результат</Badge>;
  const { red, yellow } = auditThresholds(audit.maxScore, audit.fullMaxScore, audit.checklist?.redThreshold, audit.checklist?.yellowThreshold);
  return <Badge tone={audit.score >= yellow ? 'success' : audit.score >= red ? 'warning' : 'danger'}>{audit.score >= yellow ? 'Соответствует норме' : audit.score >= red ? 'Требует внимания' : 'Ниже нормы'}</Badge>;
}
