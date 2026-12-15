import { VoxelMat, type Vec3 } from '../shared/v4_protocol';
import { VoxelWorld } from './world';
import { snap, street, type Parcel } from './city_survey';

export const {
  Air:air, WoodStud:oak, WoodPlank:walnut, WoodTrim:trim, PlasterCream:cream, PlasterOchre:ochre,
  PlasterMint:mint, PlasterTerracotta:terracotta, PlasterSlate:slate, PlasterCoral:coral,
  SteelRail:steel, MetalGunmetal:iron, DummyBlack:black, MetalBrass:brass, GlassDark:glass, GlassWarmLit:warm,
  BrickRed:brick, BrickWarm:clay, TransamericaStone:stone, TransamericaGlass:smoked, RoofSlate:tile,
  CableCarVermilion:red, Sidewalk:concrete, CybercabLightbarWarm:light, EmberAmber:amber,
  FoliageDeep:pine, FoliageOlive:olive, LaneYellow:gold,
}=VoxelMat;

/** All masonry ranges are half open in survey metres. Only the conversion to world cells rounds. */
export class CityBuilder {
  readonly world = new VoxelWorld();

  box(x:number,y:number,z:number,east:number,top:number,south:number,material:number) {
    const first=Math.round(x*5),last=Math.round(east*5),low=Math.round(y*5)+20,high=Math.round(top*5)+20;
    for(let k=Math.round(z*5)+32,end=Math.round(south*5)+32;k<end;k++)
      for(let j=low;j<high;j++) for(let i=first;i<last;i++) this.world.set(i,j,k,material);
  }

  post(x:number,y:number,z:number,top:number,width:number,material:number) {
    this.box(x-width/2,y,z-width/2,x+width/2,top,z+width/2,material);
  }

  /** A stair-stepped brace. Sweeping between successive samples gives real face connections. */
  beam(from:Vec3,to:Vec3,width:number,material:number) {
    const count=Math.ceil(Math.max(...from.map((v,i)=>Math.abs(v-to[i])))*5);
    const half=width/2;
    let [x,y,z]=from;
    for(let i=1;i<=count;i++){
      const a=from[0]+(to[0]-from[0])*i/count,b=from[1]+(to[1]-from[1])*i/count,c=from[2]+(to[2]-from[2])*i/count;
      this.box(Math.min(a,x)-half,Math.min(b,y)-half,Math.min(c,z)-half,Math.max(a,x)+half,Math.max(b,y)+half,Math.max(c,z)+half,material);
      x=a; y=b; z=c;
    }
  }

  /** Cure the uphill cut, expose a stepped downhill foundation. The actual room floor stays level. */
  floor(lot:Parcel,level:number,material:number) {
    const {x,z,east,south}=lot, y=lot.base+4*level;
    if(level===0){
      for(let i=x;i<east-.01;i+=.2){
        const bottom=snap(street(i+.1));
        if(bottom<y-.4) this.box(i,bottom,z,i+.2,y-.4,south,concrete);
      }
    }
    this.box(x,y-.2,z,east,y,south,material);
    for(let line=z;line<south-.01;line+=.8) this.box(x,y-.4,line,east,y-.2,line+.2,walnut);
    for(const side of [x,east-.4]) this.box(side,y-.6,z,side+.4,y-.2,south,walnut);
    for(const side of [z,south-.4]) this.box(x,y-.6,side,east,y-.2,side+.4,walnut);
  }

  /** Two flights and a landing with a shared opening in the upper floor. */
  stairs(x:number,y:number,z:number,finish=oak,reverse=false) {
    const start=reverse?z+5.8:z, sign=reverse?-1:1;
    const tread=(a:number,b:number,lo:number,hi:number,height:number,depth:number)=>{
      const first=start+sign*lo,last=start+sign*hi;
      this.box(a,height-depth,Math.min(first,last),b,height,Math.max(first,last),finish);
    };
    this.box(x,y+3.4,z,x+3.4,y+4.01,z+5.8,air);
    for(let i=0;i<10;i++) {
      tread(x,x+1.6,i*.4,i*.4+.4,y+.2+i*.2,.4);
      tread(x+1.8,x+3.4,i*.4,i*.4+.4,y+4-i*.2,.4);
      for(const side of [x,x+3.2]){
        const top=y+(side===x?.2+i*.2:4-i*.2);
        if(i%2===0) this.post(side+.1,top,start+sign*(i*.4+.1),top+1,.2,iron);
        tread(side,side+.2,i*.4,i*.4+.4,top+1.2,.4);
      }
    }
    tread(x,x+3.4,4,5.8,y+2,.4);
    for(const side of [x+.2,x+3.2]) this.post(side,y,start+sign*5.6,y+2,.4,walnut);
  }

  railing(x:number,z:number,east:number,south:number,y:number,material=iron) {
    this.beam([x,y+1,z],[east,y+1,south],.2,material);
    const count=Math.max(1,Math.ceil(Math.hypot(east-x,south-z)/1.2));
    for(let i=0;i<=count;i++) this.post(x+(east-x)*i/count,y-.2,z+(south-z)*i/count,y+1.2,.2,material);
  }

  /** Load-bearing arches, including the return of the intrados. */
  arch(x:number,y:number,z:number,radius:number,spring:number,alongZ:boolean,depth:number,material=iron) {
    for(let i=-radius;i<radius-.01;i+=.2) {
      const top=y+spring+Math.sqrt(Math.max(0,radius*radius-(i+.1)**2));
      const a=alongZ?x-depth/2:x+i, b=alongZ?z+i:z-depth/2;
      const c=a+(alongZ?depth:.2),d=b+(alongZ?.2:depth);
      this.box(a,y,b,c,top,d,air);
      this.box(a,top,b,c,top+.4,d,material);
    }
    for(const side of [-1,1]) this.post(x+(alongZ?0:side*(radius+.2)),y,z+(alongZ?side*(radius+.2):0),y+spring+.4,.6,material);
  }
}
