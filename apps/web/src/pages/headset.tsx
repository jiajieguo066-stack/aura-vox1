import { useState } from 'react';
import { VirtualHeadset, type Speaker } from '@aura/core';
import { withToken } from '../boot.tsx';
import { BridgeClient, socketUrl } from '../client.ts';
import { Headset } from '../Headset.tsx';
import { openMicrophone, type Microphone } from '../microphone.ts';
import { useHub } from '../use-hub.ts';
import { headline } from '../words.ts';

/** Keeps a virtual headset attached to the bridge, reconnecting after dropouts. */
function attach(token: string): VirtualHeadset {
  let socket: WebSocket | null = null;
  const device = new VirtualHeadset({ send: (b) => { if (socket?.readyState === WebSocket.OPEN) socket.send(b as Uint8Array<ArrayBuffer>); } });
  const connect = () => {
    const s = new WebSocket(socketUrl('/ws/device', token));
    s.binaryType = 'arraybuffer';
    s.onopen = () => { socket = s; device.connect(); };
    s.onmessage = (e) => device.receive(new Uint8Array(e.data as ArrayBuffer));
    s.onclose = () => { socket = null; setTimeout(connect, 1_500); };
  };
  connect();
  new Worker(new URL('../ticker.ts', import.meta.url), { type: 'module' }).onmessage = () => device.tick();
  return device;
}

function Page({ client, device }: { client: BridgeClient; device: VirtualHeadset }) {
  const s = useHub(client);
  const [speaker, setSpeaker] = useState<Speaker>('nobody');
  const [mic, setMic] = useState<Microphone | null>(null);
  const [docked, setDocked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const h = headline(s);

  const talk = (who: Speaker) => { device.speaker = who; setSpeaker(who); };
  const toggleMic = async () => {
    if (mic) {
      mic.close();
      device.micSource = null;
      setMic(null);
      return;
    }
    try {
      const m = await openMicrophone();
      device.micSource = () => m.next();
      talk('nobody');
      setMic(m);
      setError(null);
    } catch (e) {
      setError(`无法使用麦克风：${(e as Error).message}`);
    }
  };

  return (
    <>
      <p className="say"><b>{h.word}</b>{h.key}</p>
      <Headset device={device} tone={h.tone} />
      <div className="controls">
        <button type="button" aria-pressed={mic !== null} onClick={() => void toggleMic()}>{mic ? '停止使用本机麦克风' : '用本机麦克风当作耳机拾音'}</button>
        {error && <p className="error" role="alert">{error}</p>}
        <h3>或播放合成语音</h3>
        <div className="pair">
          <button type="button" aria-pressed={speaker === 'wearer'} onClick={() => talk(speaker === 'wearer' ? 'nobody' : 'wearer')}>佩戴者出声</button>
          <button type="button" aria-pressed={speaker === 'colleague'} onClick={() => talk(speaker === 'colleague' ? 'nobody' : 'colleague')}>旁人出声</button>
        </div>
        <button type="button" aria-pressed={docked} onClick={() => { device.docked = !docked; setDocked(!docked); }}>放入桌面会议仓</button>
      </div>
    </>
  );
}

withToken((token) => <Page client={new BridgeClient(token)} device={attach(token)} />);
