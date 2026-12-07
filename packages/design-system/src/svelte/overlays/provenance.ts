export interface ProvenanceMarkerFact {
  description: string;
  label: string;
  severity: 'info' | 'warning';
}

/**
 * A fact as one line, its label stated once: "label: description", or the description alone when it
 * already opens with its label (the shared partial-measurement sentence does). `rest` follows the label.
 */
export const provenanceFactText = (fact: ProvenanceMarkerFact): { label: string; rest: string } => ({
  label: fact.label,
  rest: fact.description.startsWith(fact.label) ? fact.description.slice(fact.label.length) : `: ${fact.description}`,
});

export const provenanceTitle = (facts: readonly ProvenanceMarkerFact[]): string =>
  facts
    .map((fact) => {
      const text = provenanceFactText(fact);
      return `${text.label}${text.rest}`;
    })
    .join('\n');

export const provenanceMarkerGlyph = (facts: readonly ProvenanceMarkerFact[]): '!' | 'i' =>
  facts.some((fact) => fact.severity === 'warning') ? '!' : 'i';

/** The marker's short accessible name: its distinct fact labels. The descriptions are its popover content. */
export const provenanceMarkerName = (facts: readonly ProvenanceMarkerFact[]): string =>
  [...new Set(facts.map((fact) => fact.label))].join(', ');
