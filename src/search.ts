// Lexical BM25: at a few dozen tools, embeddings add a model dependency and no measurable recall.
const K1 = 1.2;
const B = 0.75;

export interface SearchDocument {
  name: string;
  title: string;
  text: string;
}

export interface SearchHit {
  name: string;
  score: number;
}

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(token => token.length > 1)
    .map(token =>
      token.length > 3 && token.endsWith('s') && !token.endsWith('ss') ? token.slice(0, -1) : token
    );
}

export function createIndex(
  documents: SearchDocument[]
): (query: string, limit: number) => SearchHit[] {
  const docs = documents.map(doc => {
    // The name counts twice, so a name match outweighs a description mention.
    const tokens = [
      ...tokenize(doc.name),
      ...tokenize(doc.name),
      ...tokenize(doc.title),
      ...tokenize(doc.text)
    ];
    const counts = new Map<string, number>();
    for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
    return { name: doc.name, length: tokens.length, counts };
  });
  const average = docs.reduce((sum, doc) => sum + doc.length, 0) / Math.max(docs.length, 1);
  const frequency = new Map<string, number>();
  for (const doc of docs) {
    for (const token of doc.counts.keys()) frequency.set(token, (frequency.get(token) ?? 0) + 1);
  }

  return function search(query: string, limit: number): SearchHit[] {
    const terms = [...new Set(tokenize(query))];
    return docs
      .map(doc => {
        let score = 0;
        for (const term of terms) {
          const tf = doc.counts.get(term) ?? 0;
          if (tf === 0) continue;
          const df = frequency.get(term) ?? 0;
          const idf = Math.log(1 + (docs.length - df + 0.5) / (df + 0.5));
          score += (idf * (tf * (K1 + 1))) / (tf + K1 * (1 - B + (B * doc.length) / average));
        }
        return { name: doc.name, score: Math.round(score * 1000) / 1000 };
      })
      .filter(hit => hit.score > 0)
      .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
      .slice(0, limit);
  };
}
