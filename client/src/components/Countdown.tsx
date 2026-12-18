import { useEffect, useState } from "react";
import { formatTimeLeft } from "../lib/time-left";

interface CountdownProps {
  until: string;
  clockOffset: number; // server time minus this computer's time, in ms
}

// For display only. The server decides whether a bid is on time.
export function Countdown({ until, clockOffset }: CountdownProps) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 200);
    return () => window.clearInterval(timer);
  }, []);

  const left = Date.parse(until) - (now + clockOffset);

  return <span role="timer" className={left <= 60_000 ? "ending" : undefined}>
    {formatTimeLeft(left)}
  </span>;
}
