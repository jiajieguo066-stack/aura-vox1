import { withToken } from '../boot.tsx';
import { BridgeClient } from '../client.ts';
import { Hud } from '../Hud.tsx';

withToken((token) => <Hud client={new BridgeClient(token)} />);
