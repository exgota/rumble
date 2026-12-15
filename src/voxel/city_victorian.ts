import { CityBuilder, air, black, brass, brick, clay, coral, cream, glass, iron, mint, oak, ochre, red, slate, terracotta, tile, trim, walnut, warm } from './city_construction';
import { snap, street, type Parcel } from './city_survey';
import { lounge, rug, table } from './city_furniture';
import { paintedFront } from './fine_facades';

export const paints=[mint,coral,ochre,slate,cream,terracotta,mint,ochre,cream,coral,slate,mint,terracotta,cream,ochre];

export function victorian(b:CityBuilder,lot:Parcel) {
  const {id,x,z,east,south,base,roof,floors}=lot;
  const body=paints[id], accent=paints[(id+4)%paints.length];
  const westDoor=id%4===1;
  const front=south-2;
  for(let level=0;level<=floors;level++) {
    const y=base+4*level;
    b.floor({...lot,south:front},level,level===floors?tile:oak);
    if(level>0) b.stairs(x+.6,y-4,z+3.6,oak,true);
    if(level===floors) break;
    for(let i=x+.4;i<east-.3;i+=1.6) b.box(i,y-.2,z,i+.2,y,front,walnut);
    for(const side of [x,east-.4]) {
      b.box(side,y,z,side+.4,y+4,front,body);
      for(const window of [z+1.2,front-2.4]){
        b.box(side,y+1,window,side+.4,y+3,window+1.6,glass);
        b.box(side,y+1.8,window,side+.4,y+2,window+1.6,trim);
      }
    }
    b.box(x,y,z,east,y+4,z+.4,body);
    b.box(x+1,y,z,x+2.8,y+2.6,z+.4,level===0?air:warm);
    b.box(x+4.4,y+.8,z,x+6.6,y+3,z+.4,glass);
    b.box(x+5.4,y+.8,z,x+5.6,y+3,z+.4,trim);
    for(const line of [z+3.4,z+9.4]){
      b.box(x+.4,y,line,x+4.2,y+3.6,line+.2,cream);
      b.box(x+5.8,y,line,east-.4,y+3.6,line+.2,cream);
      b.box(x+.4,y+2.6,line,east-.4,y+3.6,line+.2,cream);
      for(let j=x+.6;j<x+4.2;j+=1.2) b.box(j,y,line,j+.2,y+3.6,line+.2,trim);
    }
    // Leave a hall down the east side and open landings on each end of the stairs.
    b.box(x+4,y,z+4,x+4.2,y+3.6,z+8,cream);
    b.box(x+4.2,y,z+4,x+4.4,y+.2,z+8,walnut);
    b.box(x+6.2,y,z+4.4,east-.4,y+1,z+7.8,oak);
    b.box(x+6,y+1,z+4.4,east-.4,y+1.2,z+7.8,trim);
    b.box(x+6.4,y+1,z+5,east-.6,y+1.2,z+6,iron);
    b.box(x+6.4,y+2,z+5,east-.4,y+3,z+7.4,walnut);
    table(b,x+5.2,y,z+1.8,2);
    const hearth=westDoor?east-1.6:x+1.6;
    b.box(hearth-1,y,z+9.6,hearth+1,y+3.6,z+10.2,brick);
    b.box(hearth-.6,y,z+10,hearth+.6,y+1,z+10.4,black);
    b.box(hearth-1.2,y+1.2,z+9.6,hearth+1.2,y+1.4,z+10.6,trim);
    b.post(hearth,y+1.4,z+10.2,y+1.8,.4,brass);
    const parlor=x+(westDoor?3:1.4);
    rug(b,parlor,y,front-1.8,3.2,1.6,id%2?slate:red);
    if(front-z>13 || level>0) lounge(b,x+1,y,z+.4,accent);
    else b.box(x+.6,y,z+1,x+1,y+2.2,z+3,oak);
    // Cornice and posts return into the side walls, supporting the fine front.
    b.box(x,y+3.6,front-.2,east,y+4,front+.2,trim);
    for(const side of [x,east-.4]) b.box(side,y,front-.2,side+.4,y+4,front+.2,trim);
  }
  const door=x+(westDoor?1.4:6.2);
  const steps=Math.max(0,Math.round((base-snap(street(door)))*5));
  for(let i=0;i<steps;i++) b.box(door-.8,base-(i+2)*.2,south-.6+i*.4,door+.8,base-i*.2,south-.2+i*.4,oak);
  for(let i=0;i<8;i++){
    const inset=i*.4;
    for(const side of [x+inset,east-inset-.8]) b.box(side,roof+i*.2,front-3.4,side+.8,roof+.2+i*.2,front,tile);
  }
  for(const end of [x+.4,east-.6]) b.railing(end,z+.4,end,z+3,roof);
  b.railing(x+.4,z+.4,east-.6,z+.4,roof);
  b.post(x+5.8,roof,z+4,roof+1.2,.8,clay);
  b.post(x+5.8,roof+1.2,z+4,roof+1.4,1.2,brick);
  paintedFront(b,lot,body,accent);
}
