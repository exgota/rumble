import { CityBuilder, air, black, brass, brick, clay, cream, glass, iron, mint, oak, ochre, red, slate, smoked, steel, stone, terracotta, tile, trim, walnut } from './city_construction';
import { crate, planter } from './city_furniture';
import { masonry } from './city_blocks';
import { links, snap, type Parcel } from './city_survey';

export function cannery(b:CityBuilder,lot:Parcel) {
  masonry(b,lot,brick,iron);
  b.floor(lot,0,slate);
  for(const z of [72,103.6]){
    b.box(127,4.8,z-.4,143,8.4,z+.8,air);
    for(const x of [125,143.4]) b.box(x,4.8,z,x+1.6,8.2,z+.4,mint);
    b.box(130,8.4,z-.4,140,9,z+.8,steel);
  }
  for(const side of [124,145.6]) b.box(side,4.2,85,side+.4,8.4,91,air);
  for(let bay=0;bay<3;bay++){
    const x=snap(124+bay*22/3),end=snap(124+(bay+1)*22/3);
    for(let i=x;i<end-.01;i+=.2){
      const y=snap(13+1.4*(i-x)/(end-x));
      b.box(i,y-.4,72,i+.2,y,104,mint);
      for(const z of [72,103.6]) b.box(i,12.8,z,i+.2,y,z+.4,brick);
      for(const z of [73,79,85,91,97,103]) b.box(i,y-.8,z,i+.2,y,z+.4,walnut);
    }
    b.box(end-.2,12.8,72,end,14.4,104,smoked);
    b.box(end-.4,14.2,72,end,14.4,104,steel);
    for(const z of [73,79,85,91,97,103]){
      b.box(x,12.2,z,end,12.6,z+.4,iron);
      b.beam([x,12.4,z],[end-.2,14.2,z],.4,oak);
      b.beam([end-.2,12.4,z],[end-.2,14.2,z],.2,iron);
      b.beam([end-.2,12.4,z],[x+3,13.2,z],.2,iron);
      b.post(x,9,z,13,.2,steel);
    }
  }
  for(const x of [125,143]){
    b.box(x,8.4,73,x+2,8.8,103,iron);
    for(const side of [x,x+2]) {
      b.railing(side,73,side,103,8.8,steel);
      for(let z=73;z<104;z+=6) b.post(side,8.6,z,12.6,.2,iron);
    }
    b.stairs(x===125?125:142,4.8,75,steel);
  }
  b.box(125,8.4,99,145,8.8,101,iron);
  b.railing(127,99,143,99,8.8,steel);
  b.railing(127,101,143,101,8.8,steel);
  for(const x of [125,143]) for(const z of [82,92,96,100]) {
    crate(b,x,4.8,z);
    if(z!==92) crate(b,x,6.4,z);
  }
}

export function piers(b:CityBuilder) {
  for(const [x,z,east,south] of [[160,80,182,96],[182,76,190,102],[160,116,184,126]]) {
    for(let a=x;a<east;a+=.4) b.box(a,2.4,z,a+.4,2.8,south,Math.round(a*5)%10?walnut:oak);
    for(const side of [z,south-.4]) b.box(x,2,side,east,2.4,side+.4,walnut);
    for(let a=x+2;a<east;a+=4){
      b.box(a-.4,1.8,z,a+.4,2.4,south,walnut);
      for(let c=z+2;c<south;c+=6){
        b.post(a,-3.6,c,2.2,.8,walnut);
        b.post(a,1.4,c,1.8,1,iron);
      }
    }
    for(const c of [z+.4,south-.4]) for(let a=x+1;a<east;a+=4) {
      b.post(a,2.8,c,3.6,.4,iron);
      b.post(a,3.4,c,3.6,.6,stone);
    }
  }
  for(const x of [173.6,178.4]) for(const z of [94,118]) {
    b.post(x,2.8,z,3.6,1.4,iron);
    b.post(x,3.6,z,12,.8,terracotta);
    b.beam([x,3.6,z],[352-x,10.6,z],.4,terracotta);
    b.box(173,10,z-.4,179,10.8,z+.4,terracotta);
    b.box(174.8,10.4,z-2,177.2,10.8,z+2,iron);
  }
  for(const z of [89,118]) {
    b.box(173.2,2.8,z,178.8,3.2,z+4,iron);
    for(let i=0;i<2;i++) b.stairs(174.2,2.8+i*4,z-1,steel);
  }
  b.box(174.4,12,103,177.6,12.6,106,terracotta);
  b.post(176,6.4,104.6,12.4,.2,iron);
  b.post(176,6.2,104.6,6.6,.8,brass);
  b.box(173.6,6.8,117,176,9.6,120,terracotta);
  b.box(173.6,7.8,117,176,9,120,glass);
  for(const [x,z] of [[161,82],[180,91],[186,87],[166,120]]) crate(b,x,2.8,z);
  for(const [x,z] of [[166,103],[165,135],[181,150],[173,164]]) {
    for(let i=-16;i<=16;i++) {
      const width=snap(1.2-.8*(i/16)**2);
      const a=z+i*.2;
      b.box(x-width,-1.4,a,x+width,-1,a+.2,walnut);
      for(const edge of [-width,width]) b.box(x+edge-.2,-1.2,a,x+edge+.2,-.4,a+.2,oak);
      if(i%8===0) b.box(x-width,-.8,a,x+width,-.6,a+.4,oak);
    }
    b.post(x,-1,z-1.4,0,1.6,trim);
    b.post(x,0,z-1.4,.6,1.2,smoked);
    b.post(x,.6,z-1.4,.8,1.6,red);
  }
}

/** Decks with separate four-metre truss bays and end seats. */
export function crossings(b:CityBuilder) {
  for(const [x,z,east,south,y,top,width,style] of links){
    const horizontal=east!==x,length=horizontal?east-x:south-z;
    const finish=style==='crane'?terracotta:style==='glass'?steel:iron;
    const section=(a:number,h:number,side:number):[number,number,number]=>[x+(horizontal?a:side),snap(y+(top-y)*a/length)+h,z+(horizontal?side:a)];
    const transform=(a:number,h:number,side:number,c:number,k:number,end:number,m:number)=>{
      const from=section(a,h,side),to=section(c,k,end);
      b.box(...from,...to,m);
    };
    for(let i=0;i<length*5;i++){
      const t=i*.2;
      transform(t,-.4,-width/2,t+.2,0,width/2,style==='garden'?oak:steel);
      for(const side of [-width/2,width/2-.2]){
        transform(t,-.6,side,t+.2,0,side+.2,finish);
        transform(t,1,side,t+.2,1.2,side+.2,finish);
        if(style==='glass') {
          if(i%10<2) transform(t,0,side,t+.2,2.6,side+.2,smoked);
          transform(t,2.4,side,t+.2,2.6,side+.2,steel);
        }
        if(style==='crane') transform(t,1.4,side,t+.2,1.8,side+.2,finish);
      }
      if(style==='glass') transform(t,2.6,-width/2,t+.2,2.8,width/2,smoked);
    }
    for(let t=0;t<length;t+=2){
      for(const side of [-width/2+.1,width/2-.1]){
        b.beam(section(t,t%4?1.2:0,side),section(t+2,t%4?0:1.2,side),.2,finish);
        b.beam(section(t,-.4,side),section(t,style==='glass'?2.8:1.2,side),.2,finish);
      }
      if(style==='glass') b.beam(section(t,2.6,-width/2),section(t,2.6,width/2),.2,steel);
    }
    if(style==='garden') for(const edge of [94,97]) for(let i=0;i<5;i++) planter(b,edge,13.2,102+4*i,1,3.8);
  }
}
