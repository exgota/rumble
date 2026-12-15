import { CityBuilder, amber, black, brass, brick, clay, cream, gold, iron, light, mint, oak, ochre, olive, pine, red, slate, stone, terracotta, tile, trim, walnut } from './city_construction';
import { hash3 } from './noise';

export function table(b:CityBuilder,x:number,y:number,z:number,length=2.4,chairs=true,lamps=false) {
  const left=x-length/2,right=x+length/2;
  b.box(left,y+.6,z-.6,right,y+.8,z+.6,oak);
  for(const end of [left+.2,right-.2]) for(const side of [-.4,.4]) b.post(end,y,z+side,y+.6,.2,walnut);
  const count=Math.max(1,Math.floor(length/1.2));
  for(let i=0;i<count;i++){
    const center=left+(i+.5)*length/count;
    for(const side of [-1,1]){
      const seat=z+side;
      b.box(center-.4,y+.4,seat-.4,center+.4,y+.6,seat+.4,chairs?walnut:red);
      if(chairs) b.box(center-.4,y+.6,seat+side*.3-.1,center+.4,y+1.2,seat+side*.3+.1,walnut);
      for(const end of [-.2,.2]) for(const corner of [-.2,.2]) b.post(center+end,y,seat+corner,y+.4,.2,chairs?walnut:iron);
      if(lamps) b.box(center-.2,y+.8,seat-side*.6-.2,center+.2,y+1,seat-side*.6+.2,trim);
    }
    if(lamps && i%2===0){
      b.post(center,y+.8,z,y+1.2,.2,brass);
      b.post(center,y+1.2,z,y+1.4,.6,light);
      b.post(center,y+1.4,z,y+1.6,.4,mint);
    }
  }
}

export function rug(b:CityBuilder,x:number,y:number,z:number,width:number,depth:number,material=red) {
  for(const [inset,color] of [[0,brick],[.2,ochre],[.4,material]]) b.box(x+inset,y,z+inset,x+width-inset,y+.2,z+depth-inset,color);
  for(let i=.8;i<width-.6;i+=1.2) for(const side of [.4,depth-.6]) b.box(x+i,y,z+side,x+i+.4,y+.2,z+side+.2,cream);
}

export function lounge(b:CityBuilder,x:number,y:number,z:number,cloth=mint) {
  b.box(x,y,z,x+3,y+.2,z+1,walnut);
  b.box(x,y+.2,z,x+3,y+1,z+.2,cloth);
  for(const arm of [x,x+2.8]) b.box(arm,y+.2,z,arm+.2,y+.8,z+1,cloth);
  for(let i=0;i<3;i++) b.box(x+.2+i*.8,y+.2,z+.2,x+1+i*.8,y+.6,z+1,cloth);
  b.box(x+.2,y+.6,z+.2,x+.8,y+1,z+.4,ochre);
  b.box(x+2,y+.6,z+.2,x+2.6,y+1,z+.4,cream);
  b.box(x+.6,y,z+1.8,x+2.4,y+.4,z+2.6,oak);
  b.box(x+1,y+.4,z+2,x+1.6,y+.6,z+2.4,trim);
}

export function shelves(b:CityBuilder,x:number,y:number,z:number,depth:number,rows:number,seed:number) {
  const bindings=[red,clay,walnut,mint,iron,cream,slate,ochre,brick,tile,pine];
  for(let i=0;i<=rows;i++) {
    const shelf=y+i*.8;
    b.box(x,shelf,z,x+.6,shelf+.2,z+depth,oak);
    if(i===rows) break;
    for(let j=0;j<depth*5;j++) {
      const sample=hash3(i,j,seed,147);
      const height=sample<.22?.6:.8;
      b.box(x,shelf+.2,z+j*.2,x+.4,shelf+height,z+j*.2+.2,bindings[Math.floor(sample*bindings.length)]);
    }
  }
  for(let i=0;i<depth;i+=2) b.box(x,y,z+i,x+.6,y+rows*.8,z+i+.2,walnut);
}

export function crate(b:CityBuilder,x:number,y:number,z:number,width=1.6) {
  b.box(x,y,z,x+width,y+1.4,z+width,oak);
  for(const side of [x,x+width-.2]) for(const face of [z,z+width-.2]) b.box(side,y,face,side+.2,y+1.4,face+.2,walnut);
  for(const face of [z-.1,z+width+.1]) b.beam([x+.1,y+.1,face],[x+width-.1,y+1.3,face],.2,walnut);
  for(const line of [x+.4,x+width-.6]) b.box(line,y+1.4,z,line+.2,y+1.6,z+width,iron);
}

export function planter(b:CityBuilder,x:number,y:number,z:number,width:number,depth:number) {
  b.box(x,y,z,x+width,y+.6,z+depth,stone);
  b.box(x+.2,y+.6,z+.2,x+width-.2,y+1,z+depth-.2,pine);
  for(let i=.2;i<width-.3;i+=.6) for(let j=.2;j<depth-.3;j+=.6){
    const seed=hash3(Math.round(5*i),Math.round(5*j),Math.round(x),22);
    b.box(x+i,y+1,z+j,x+i+.4,y+1.2+seed*.4,z+j+.4,seed<.15?terracotta:olive);
  }
}

export function tree(b:CityBuilder,x:number,y:number,z:number,size=1) {
  const seed=Math.floor(x+3*z);
  b.post(x,y,z,y+4.4*size,.4,walnut);
  for(let i=0;i<9;i++){
    const angle=i*2.4+seed, spread=(i<6?1.2:.48)*size;
    const a=x+Math.sin(angle)*spread,c=z+Math.cos(angle)*spread,h=y+(i<6?4.4:5.6)*size;
    b.beam([x,y+3*size,z],[a,h,c],.2,walnut);
    const radius=(.88+hash3(i,seed,1,301)*.56)*size;
    for(let u=-radius;u<radius;u+=.2) for(let v=-radius;v<radius;v+=.2) {
      const depth=radius**2-u*u-v*v;
      if(depth<.01) continue;
      const variation=hash3(Math.round(5*u),Math.round(5*v),i,seed);
      const extent=Math.sqrt(depth)*(.83+.32*variation);
      b.box(a+u,h-extent,c+v,a+u+.2,h+extent,c+v+.2,variation<.34?pine:olive);
    }
  }
}

export function hydrant(b:CityBuilder,x:number,y:number,z:number) {
  b.post(x,y,z,y+.2,.8,iron);
  b.post(x,y+.2,z,y+1,.4,red);
  b.box(x-.6,y+.4,z-.2,x+.6,y+.8,z+.2,red);
  for(const side of [-.6,.6]) b.post(x+side,y+.4,z,y+.8,.2,brass);
  b.post(x,y+.8,z,y+1,.6,red);
  b.post(x,y+1,z,y+1.2,.4,red);
  b.post(x,y+1.2,z,y+1.4,.2,gold);
}

export function rack(b:CityBuilder,x:number,y:number,z:number) {
  b.box(x,y,z,x+1.2,y+2.6,z+1,black);
  for(const edge of [x,x+1]) b.box(edge,y,z,edge+.2,y+2.6,z+1,iron);
  for(let i=0;i<6;i++){
    const h=y+.2+.4*i;
    b.box(x,h,z+.2,x+1.2,h+.2,z+.8,iron);
    for(const side of [x,x+1]) b.box(side,h,z+.2,side+.2,h+.2,z+.4,i%2?amber:brass);
  }
}
