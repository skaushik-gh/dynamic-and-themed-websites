import type { Card as CardData } from "../lib/data";

export default function Card({ title, url, excerpt, sourceHost, imageUrl }: CardData) {
  return (
    <a className="card" href={url} target="_blank" rel="noopener noreferrer">
      {imageUrl && (
        // eslint-disable-next-line @next/next/no-img-element -- external, arbitrary-domain source images
        <img className="card-image" src={imageUrl} alt="" loading="lazy" />
      )}
      <div className="card-body">
        <h3>{title}</h3>
        <p>{excerpt}</p>
        <span className="card-source">{sourceHost} ↗</span>
      </div>
    </a>
  );
}
