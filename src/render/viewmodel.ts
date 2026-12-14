import * as THREE from 'three';
import type { RenderSnapshot, ToolId } from '../shared/contracts';
import { Model } from './bodies';

const accents: Record<ToolId,number> = {
  rocket:0xff821d, cutter:0x26e1ef, winch:0xffc128, vortex:0xa184ff, sling:0x66fcb2, strike:0xff4646,
};

function instrument(tool: ToolId) {
  const shell = new Model(), light = new Model();
  const ink = 0x18232d, trim = 0x526673, ceramic = 0xe6dcc2, accent = accents[tool];
  const ring = (radius: number, width: number, position: number, color = trim) =>
    shell.add(new THREE.CylinderGeometry(radius,radius,width,24).rotateX(Math.PI/2),color,0,0,position);
  shell.box(ink,0,-.068,.04,.154,.196,.47,.028);
  shell.box(ceramic,0,0,.019,.195,.156,.33,.031);
  shell.box(trim,0,.077,.041,.121,.025,.24,.008);
  shell.box(ink,0,.093,.055,.105,.014,.199,.006);
  for (let index = 0; index < 6; index++)
    light.box(accent,0,.101,.112-index*.025,.079,.004,.014);
  for (const side of [-1,1]) {
    shell.box(accent,side*.095,.013,.02,.022,.092,.262,.009);
    for (let slot = 0; slot < 5; slot++)
      shell.box(ink,side*.106,.02,.089-slot*.036,.007,.055,.016);
  }
  ring(.102,.23,-.232,ink);
  for (let index = 0; index < 4; index++) ring(.112,.013,-.149-index*.043);
  if (tool === 'rocket' || tool === 'strike') {
    ring(.131,.176,-.409,accent);
    ring(.141,.042,-.484,ink);
    ring(.14,.023,-.335,ceramic);
    for (let index = 0; index < 8; index++) {
      const angle = index*Math.PI/4;
      shell.box(ink,.127*Math.cos(angle),.127*Math.sin(angle),-.413,.021,.021,.063,.004);
    }
    if (tool === 'strike') shell.box(ink,0,.155,-.404,.146,.109,.071,.022);
  } else if (tool === 'winch') {
    for (let index = 0; index < 9; index++) {
      shell.add(new THREE.TorusGeometry(.11,.011,6,24),index%2 ? accent : ink,0,0,-.31-index*.02);
    }
    ring(.138,.041,-.49);
  } else {
    const count = tool === 'cutter' ? 2 : tool === 'vortex' ? 5 : 3;
    for (let index = 0; index < count; index++) {
      const angle = index*2*Math.PI/count;
      const x = Math.cos(angle)*.121, y = Math.sin(angle)*.121;
      shell.box(ink,x,y,-.408,.055,.062,.247,.014);
      light.box(accent,x,y,-.486,.058,.064,.052,.009);
    }
    light.add(new THREE.IcosahedronGeometry(.085,2),accent,0,0,-.45);
  }
  const group = new THREE.Group();
  group.add(new THREE.Mesh(shell.finish(),new THREE.MeshStandardMaterial({
    vertexColors:true,roughness:.37,metalness:.24,
  })),new THREE.Mesh(light.finish(),new THREE.MeshBasicMaterial({vertexColors:true})));
  return group;
}

export class Viewmodel {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(64,1,.02,3);
  private readonly tools = new Map<ToolId,THREE.Group>();
  private current?: THREE.Group;
  private recoilAt = -100;

  constructor() {
    const light = new THREE.DirectionalLight(0xfff1d2,2.73);
    light.position.set(-3,5,-1);
    this.scene.add(light,new THREE.HemisphereLight(0xdaf0ff,0xc79064,1.2));
    for (const key of Object.keys(accents) as ToolId[]) {
      const model = instrument(key);
      model.visible = false;
      this.scene.add(model);
      this.tools.set(key,model);
    }
  }

  reset() { this.recoilAt = -100; }

  draw(renderer: THREE.WebGLRenderer,snapshot: RenderSnapshot) {
    if (this.current) this.current.visible = false;
    const model = this.current = this.tools.get(snapshot.activeTool)!;
    model.visible = true;
    const time = snapshot.simTimeSec+snapshot.alpha/60;
    for (let index = 0; index < snapshot.audioEvents.length; index++) {
      const kind = snapshot.audioEvents[index].kind;
      if (kind === 'rocket_launch' || kind === 'vortex_fling' || kind === 'winch_attach' || kind === 'orbital_strike'
        || (kind === 'metal_groan' && snapshot.activeTool === 'sling'))
        this.recoilAt = snapshot.simTimeSec;
    }
    if (snapshot.activeTool === 'cutter' && snapshot.smokeCarves.length) this.recoilAt = snapshot.simTimeSec;
    const recoil = (snapshot.activeTool === 'cutter' ? .22 : 1) * Math.exp(-13*Math.max(0,time-this.recoilAt));
    const shift = Math.min(1,this.camera.aspect/1.45);
    model.position.set(.389*shift,-.336+.004*Math.sin(time*2.7),-.49+.059*recoil);
    model.rotation.set(.089+.151*recoil,.179,-.11-.04*recoil);
    renderer.clearDepth();
    renderer.render(this.scene,this.camera);
  }
}
