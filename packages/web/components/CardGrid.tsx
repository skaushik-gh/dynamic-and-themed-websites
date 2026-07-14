import type { Card as CardData } from "../lib/data";
import Card from "./Card";

export default function CardGrid({ cards }: { cards: CardData[] }) {
  if (cards.length === 0) return null;
  return (
    <div className="card-grid">
      {cards.map((c) => (
        <Card key={c.url} {...c} />
      ))}
    </div>
  );
}
