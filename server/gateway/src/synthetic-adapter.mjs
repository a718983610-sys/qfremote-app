import { randomUUID } from 'node:crypto';
import { GatewayError } from './storage.mjs';

// No host input, OS privilege change, shell, network or real Bridge implementation exists here.
export class SyntheticAdapter {
  constructor() { this.devices = new Map(); this.connections = new Map(); this.effects = []; this.connectAttempts = 0; this.disconnects = 0; }
  addDevice(id) { this.devices.set(id, { id, offlineUntil: 0, clicks: [], text: '', elevated: false, rebootCount: 0, drags: [], clipboard: '' }); }
  isConnected(handle) { return !!handle && this.connections.has(handle.id) && this.devices.get(handle.deviceId)?.offlineUntil <= Date.now(); }
  async connect(deviceId, { signal } = {}) {
    this.connectAttempts++;
    if (signal?.aborted) throw new GatewayError('CANCELLED', 409);
    const d = this.devices.get(deviceId);
    if (!d || d.offlineUntil > Date.now()) throw new GatewayError('DEVICE_OFFLINE', 503);
    const handle = { id: randomUUID(), deviceId }; this.connections.set(handle.id, handle); return handle;
  }
  async disconnect(handle) { if (handle) this.connections.delete(handle.id); this.disconnects++; }
  async execute(handle, action, args, { signal } = {}) {
    if (signal?.aborted) throw new GatewayError('CANCELLED', 409);
    if (!this.connections.has(handle.id)) throw new GatewayError('CONNECTION_LOST', 503);
    const d = this.devices.get(handle.deviceId);
    if (d.offlineUntil > Date.now()) throw new GatewayError('DEVICE_OFFLINE', 503);
    if (action === 'click') d.clicks.push({ x: args.x, y: args.y });
    else if (action === 'input') d.text += args.text;
    else if (action === 'elevate') d.elevated = true;
    else if (action === 'drag') d.drags.push({ fromX: args.fromX, fromY: args.fromY, toX: args.toX, toY: args.toY, button: args.button || 'left', steps: args.steps || 12 });
    else if (action === 'clipboard_set') d.clipboard = args.text;
    else if (action === 'clipboard_get') { this.effects.push({ deviceId: d.id, action, requestId: args.requestId }); return { state: 'EFFECT_VERIFIED', synthetic: true, action, clipboardText: d.clipboard, effectCount: this.effects.length }; }
    else if (action === 'reboot') {
      d.rebootCount++; d.offlineUntil = Date.now() + 30;
      for (const [id, h] of this.connections) if (h.deviceId === d.id) this.connections.delete(id);
    } else throw new GatewayError('ACTION_NOT_SUPPORTED', 400);
    this.effects.push({ deviceId: d.id, action, requestId: args.requestId });
    return { state: 'EFFECT_VERIFIED', synthetic: true, action, effectCount: this.effects.length };
  }
}
