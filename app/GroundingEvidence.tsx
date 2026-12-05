import type { Source } from "@/lib/types";

export type GroundingEvidenceData = {
  sources?: Source[];
  searchSuggestions?: string[];
  groundedAnswers?: string[];
};

export default function GroundingEvidence({ evidence }: { evidence: GroundingEvidenceData | null }) {
  if (!evidence || (!evidence.sources?.length && !evidence.groundedAnswers?.length && !evidence.searchSuggestions?.length)) return null;
  return (
    <details className="grounding-evidence">
      <summary>Gemini evidence & Google Search ({evidence.sources?.length ?? 0} sources)</summary>
      {evidence.groundedAnswers?.map((text, index) => <pre key={index}>{text}</pre>)}
      {!!evidence.sources?.length && <ul>{evidence.sources.map((source) => <li key={source.id}><a href={source.url} target="_blank" rel="noopener noreferrer">{source.title}</a></li>)}</ul>}
      {evidence.searchSuggestions?.map((html, index) => (
        <iframe key={index} title={`Google Search suggestions ${index + 1}`} srcDoc={html}
          sandbox="allow-popups allow-popups-to-escape-sandbox" referrerPolicy="no-referrer" />
      ))}
    </details>
  );
}
