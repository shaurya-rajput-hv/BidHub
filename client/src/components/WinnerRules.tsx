export function WinnerRules() {
  return <details className="rules">
    <summary>How is the winner decided?</summary>
    <ol>
      <li><strong>The highest bid wins.</strong></li>
      <li><strong>Same amount? The earlier bid wins.</strong> What counts is when your bid reaches us, not when you press the button.</li>
      <li><strong>Same amount at the same moment? The lower bidder number wins.</strong> We compare times to a thousandth of a second. You get your number when you register.</li>
      <li><strong>Bids that reach us after the auction ends do not count.</strong> Don’t wait for the last second, because a slow connection can make your bid late.</li>
      <li><strong>The leader can still change just after the end,</strong> while we finish processing the bids. The final winner is declared after that.</li>
    </ol>
  </details>;
}
