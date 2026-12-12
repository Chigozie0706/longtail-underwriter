export function Brand({ onClick }: { onClick: () => void }) {
  return (
    <button className="brand" onClick={onClick} aria-label="LongTail Underwriter home">
      <span className="brand-mark"><span /></span>
      <span>LongTail <strong>Underwriter</strong></span>
    </button>
  )
}
