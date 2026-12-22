import { useState } from 'react';
import { mount } from '../boot.tsx';
import { Headset } from '../Headset.tsx';
import { Hud } from '../Hud.tsx';
import { LocalClient } from '../local-client.ts';
import { Memory } from '../Memory.tsx';
import { useHub } from '../use-hub.ts';
import { headline } from '../words.ts';

const LINE = '打开日历，查看明天的安排，把周报发给王总';

function Demo({ client }: { client: LocalClient }) {
  const s = useHub(client)!;
  const [linkUp, setLinkUp] = useState(true);
  const [docked, setDocked] = useState(false);
  const h = headline(s);
  const idle = s.session.state === 'idle' && !s.recording;

  return (
    <main className="stage">
      <header>
        <h1>AURA VOX-1 软件演示</h1>
        <p>按左边耳机上的红键操作。语音是合成的，录音是示例，执行端只做演练，不会控制你的电脑。</p>
      </header>
      <div className="scene">
        <div className="left">
          <Headset device={client.headset} tone={h.tone} />
          <div className="controls">
            <h3>{s.mode === 'command' ? (s.listening ? '现在对耳机说' : '先按一下红键，再说话') : '试一试指挥模式'}</h3>
            {s.mode === 'command' ? (
              <>
                <button type="button" disabled={!s.listening} onClick={() => client.say(LINE, 'wearer')}>佩戴者说：{LINE}</button>
                <button type="button" disabled={!s.listening} onClick={() => client.say(LINE, 'colleague')}>旁人说同一句话</button>
              </>
            ) : (
              <button type="button" disabled={!idle || !s.link.connected} onClick={() => client.send({ type: 'mode', mode: 'command' })}>切到指挥模式</button>
            )}
            <h3>制造意外</h3>
            <div className="pair">
              <button type="button" aria-pressed={!linkUp} onClick={() => { client.setLink(!linkUp); setLinkUp(!linkUp); }}>断开链路</button>
              <button type="button" aria-pressed={docked} onClick={() => { client.headset.docked = !docked; setDocked(!docked); }}>放入会议仓</button>
            </div>
          </div>
        </div>
        <div className="middle"><Hud client={client} /></div>
        <div className="right phone"><Memory client={client} microphone={false} /></div>
      </div>
    </main>
  );
}

mount(<Demo client={new LocalClient()} />);
