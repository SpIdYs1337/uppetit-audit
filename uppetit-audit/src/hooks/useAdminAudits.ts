import useSWR from 'swr';
import { fetcher } from '@/lib/fetcher';
import { Audit, Location } from '@prisma/client';

export interface ParsedAnswer {
  id: string;
  zone?: string;
  question: string;
  isOk: boolean;
  isSkipped?: boolean;
  penalty: number;
  comment?: string;
  photos?: string[];
  photoBase64?: string;
}

// ДОБАВЛЕНО: Декларируем и экспортируем структуру локации для всего проекта
export type EnrichedLocation = Location & {
  tu?: { id: string; name: string | null; login: string } | null;
  tus?: { id: string; name: string | null; login: string }[];
  audits?: { id: string; date: Date | string; score: number; maxScore: number | null }[];
  _count?: { audits: number };
};

// ИЗМЕНЕНО: Базовый тип аудита теперь использует обновленную EnrichedLocation
export type EnrichedAudit = Audit & {
  fullMaxScore?: number | null;
  location?: EnrichedLocation | null;
  user?: { id: string; login: string } | null;
  checklist?: { id: string; title: string; version: number; redThreshold?: number; yellowThreshold?: number } | null;
  answers: ParsedAnswer[];
};

export function useAdminAudits() {
  const { data: audits, error, isLoading, mutate } = useSWR<EnrichedAudit[]>('/api/audits', fetcher);

  const deleteAudit = async (id: string) => {
    const res = await fetch(`/api/audits?id=${id}`, { method: 'DELETE' });
    if (!res.ok) throw new Error('Ошибка сервера');
    
    mutate(audits?.filter(a => a.id !== id), false);
  };

  const clearHistory = async () => {
    const res = await fetch(`/api/audits?clearAll=true`, { method: 'DELETE' });
    if (!res.ok) throw new Error('Ошибка сервера');
    
    mutate([], false);
  };

  return {
    audits: audits || [],
    isLoading,
    isError: !!error,
    deleteAudit,
    clearHistory
  };
}
