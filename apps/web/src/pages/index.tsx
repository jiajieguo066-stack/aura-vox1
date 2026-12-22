import { withToken } from '../boot.tsx';
import { BridgeClient } from '../client.ts';
import { Memory } from '../Memory.tsx';

withToken((token) => <Memory client={new BridgeClient(token)} microphone />);
