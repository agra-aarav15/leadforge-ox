export type Stage = "new" | "contacted" | "negotiating" | "won" | "lost";
export type Source = "maps" | "search" | "crawl" | "manual";

export interface AuditResult {
  ok: boolean;
  https: boolean;
  ms: number;
  title?: string;
  hasViewport: boolean;
  hasCta: boolean;
  score: number; // 0-100 site quality
  estLeakPerMonth: number;
  notes: string[];
  at: string;
}

export interface ChatMessage {
  role: "user" | "assistant";
  text: string;
  at: string;
}

export interface Lead {
  id: string;
  name: string;
  category?: string;
  city?: string;
  address?: string;
  phone?: string;
  whatsapp?: string;
  email?: string;
  website?: string;
  instagram?: string;
  facebook?: string;
  rating?: number;
  reviews?: number;
  source: Source;
  score: number;
  scoreReason?: string;
  audit?: AuditResult;
  stage: Stage;
  notes?: string;
  chat: ChatMessage[];
  dealValue?: number;
  dealId?: string;
  createdAt: string;
}

export interface Candidate {
  id: string;
  name: string;
  category?: string;
  city?: string;
  address?: string;
  phone?: string;
  website?: string;
  email?: string;
  instagram?: string;
  facebook?: string;
  whatsapp?: string;
  source: Source;
  meta?: string;
}

export const STAGES: Stage[] = ["new", "contacted", "negotiating", "won", "lost"];
