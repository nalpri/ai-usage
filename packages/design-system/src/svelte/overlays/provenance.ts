export interface ProvenanceMarkerFact {
  description: string;
  label: string;
  severity: 'info' | 'warning';
}

export const provenanceTitle = (facts: readonly ProvenanceMarkerFact[]): string =>
  facts.map((fact) => `${fact.label}: ${fact.description}`).join('\n');

export const provenanceMarkerGlyph = (facts: readonly ProvenanceMarkerFact[]): '!' | 'i' =>
  facts.some((fact) => fact.severity === 'warning') ? '!' : 'i';

/** The marker's short accessible name: its distinct fact labels. The descriptions are its popover content. */
export const provenanceMarkerName = (facts: readonly ProvenanceMarkerFact[]): string =>
  [...new Set(facts.map((fact) => fact.label))].join(', ');
