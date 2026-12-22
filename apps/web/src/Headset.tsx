import { useEffect, useRef, useState } from 'react';
import type { VirtualHeadset } from '@aura/core';
import type { Tone } from './words.ts';

/** The headset itself. Its red key is the real control: press, double press, or hold. */
export function Headset({ device, tone }: { device: VirtualHeadset; tone: Tone }) {
  const [down, setDown] = useState(false);
  const held = useRef(false);
  const set = (next: boolean) => {
    if (held.current === next) return;
    held.current = next;
    device.key(next);
    setDown(next);
  };
  useEffect(() => {
    // Releasing outside the key, or switching windows, must still release it.
    const up = () => set(false);
    addEventListener('pointerup', up);
    addEventListener('pointercancel', up);
    addEventListener('blur', up);
    return () => {
      removeEventListener('pointerup', up);
      removeEventListener('pointercancel', up);
      removeEventListener('blur', up);
    };
  });
  return (
    <figure className="headset">
      <svg viewBox="0 0 400 380" role="img" aria-label="AURA VOX-1 单耳示意">
        <defs>
          <linearGradient id="ti" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#f3f1ec" /><stop offset=".45" stopColor="#bdb9b0" /><stop offset="1" stopColor="#85817a" /></linearGradient>
          <linearGradient id="pod" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#dedbd4" /><stop offset="1" stopColor="#96928a" /></linearGradient>
          <radialGradient id="face" cx=".35" cy=".3" r=".9"><stop offset="0" stopColor="#efede8" /><stop offset="1" stopColor="#a5a198" /></radialGradient>
        </defs>
        <ellipse cx="205" cy="354" rx="120" ry="12" fill="#000" opacity=".13" />
        <path d="M118 292C58 226 62 96 168 56c86-32 158 32 142 104-7 32-32 48-58 60" fill="none" stroke="#55524c" strokeWidth="27" strokeLinecap="round" transform="translate(4 7)" opacity=".35" />
        <path d="M118 292C58 226 62 96 168 56c86-32 158 32 142 104-7 32-32 48-58 60" fill="none" stroke="url(#ti)" strokeWidth="25" strokeLinecap="round" />
        <path d="M112 282C62 216 68 104 170 63c74-27 134 22 130 82" fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" opacity=".75" />
        <rect x="94" y="252" width="58" height="92" rx="28" fill="url(#pod)" />
        <rect x="102" y="260" width="12" height="70" rx="6" fill="#fff" opacity=".35" />
        <path d="M112 326h22" stroke="#4b4843" strokeWidth="4" strokeLinecap="round" />
        <circle cx="224" cy="236" r="72" fill="#4b4843" opacity=".35" transform="translate(3 7)" />
        <circle cx="224" cy="236" r="72" fill="url(#face)" />
        <circle cx="224" cy="236" r="71" fill="none" stroke="#fff" strokeOpacity=".6" strokeWidth="2" />
        <circle className={`ring ${tone}`} cx="224" cy="236" r="55" fill="none" strokeWidth="5" />
        <path d="M272 292c14 12 32 14 50 6" stroke="url(#ti)" strokeWidth="13" strokeLinecap="round" fill="none" />
        <g fill="#4b4843"><circle cx="310" cy="299" r="2.5" /><circle cx="318" cy="298" r="2.5" /></g>
      </svg>
      <button
        type="button" id="stop-key" className={down ? 'down' : undefined} aria-label="耳机按键。按一下、连按两下或长按"
        onPointerDown={(e) => { if (e.button === 0) set(true); }}
        onKeyDown={(e) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); set(true); } }}
        onKeyUp={(e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); set(false); } }}
        onContextMenu={(e) => e.preventDefault()}
      />
    </figure>
  );
}
