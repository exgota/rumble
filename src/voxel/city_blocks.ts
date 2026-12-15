import { CityBuilder,air,brass,brick,clay,cream,glass,iron,light,mint,oak,ochre,red,slate,smoked,steel,stone,terracotta,tile,trim,walnut,warm } from './city_construction';
import { crate, lounge, rack, rug, table } from './city_furniture';
import { snap, street, type Parcel } from './city_survey';

/** Recessed, divided lights between regularly spaced masonry piers. */
export function masonry(b:CityBuilder,lot:Parcel,wall:number,finish:number) {
  const {x,z,east,south,base,roof,floors,purpose}=lot;
  for(const parallel of [false,true]){
    const start=parallel?z:x, end=parallel?south:east;
    const count=Math.max(2,Math.floor((end-start)/3));
    for(const side of [-1,1]){
      const edge=parallel?(side===1?east:x):(side===1?south:z);
      const face=(a:number,y:number,d:number,c:number,top:number,f:number,m:number)=>{
        const lo=edge+(side===1?d:-f),hi=edge+(side===1?f:-d);
        if(parallel) b.box(lo,y,a,hi,top,c,m);
        else b.box(a,y,lo,c,top,hi,m);
      };
      face(start,base,-.4,end,roof,0,wall);
      for(let level=0;level<floors;level++) {
        const y=base+level*4;
        const shop=level===0 && purpose==='shop';
        face(start,y+3.4,-.4,end,y+3.8,.2,finish);
        for(let i=0;i<count;i++){
          const center=snap(start+(i+.5)*(end-start)/count), half=snap((end-start)/count*.5-.6);
          const entry=level===0 && i===Math.floor(count/2);
          if(entry){
            face(center-1.2,y,-.6,center+1.2,y+2.8,.2,air);
            const outer=parallel?edge:center;
            for(let step=0;step<Math.round(5*(base-street(outer)));step++){
              face(center-1.2,y-.4-step*.2,step*.4,center+1.2,y-.2*step,step*.4+.4,stone);
            }
          } else {
            const sill=y+(shop?.4:1);
            face(center-half,sill,-.4,center+half,y+3,0,air);
            face(center-half,sill,-.4,center+half,y+3,-.2,(level+i)%3===0?warm:glass);
            face(center-.2,sill,-.4,center,y+3,0,finish);
            face(center-half,y+2.4,-.4,center+half,y+2.6,0,finish);
            face(center-half-.2,sill-.2,-.2,center+half+.2,sill,.2,trim);
            face(center-half-.2,y+3,-.2,center+half+.2,y+3.2,.2,finish);
          }
          if(shop && !parallel && side===1){
            const color=lot.id%2?red:mint;
            for(let step=0;step<4;step++) face(center-half-.4,y+3.2-step*.2,step*.4,center+half+.4,y+3.4-step*.2,step*.4+.4,color);
            for(let stripe=center-half-.4;stripe<center+half+.4;stripe+=.4) face(stripe,y+2.4,1.4,stripe+.2,y+2.8,1.6,cream);
          }
        }
      }
      face(start,roof-.2,-.4,end,roof+.2,.4,finish);
      face(start,roof+.2,-.4,end,roof+.6,0,wall);
      face(start,roof+.6,-.4,end,roof+.8,.2,trim);
    }
  }
}

export function block(b:CityBuilder,lot:Parcel) {
  const {x,z,east,south,id,base,floors,roof,purpose}=lot;
  const market=purpose==='shop', cafe=market||purpose==='bakery';
  const wall=market?[clay,cream,terracotta,ochre][id%4]:[brick,clay,brick,slate][id%4];
  const finish=market?red:purpose==='fish'?mint:walnut;
  const wide=east-x>10,deep=south-z>=10;
  for(let level=0;level<=floors;level++) b.floor(lot,level,level===floors?concrete:oak);
  masonry(b,lot,wall,finish);
  for(let level=0;level<floors;level++){
    const y=base+level*4;
    if(deep) b.stairs(x+.8,y,z+1.8,market?steel:oak);
    if(market && level>0){
      const end=east+.8;
      b.box(east,y-.2,z+.4,end+.8,y,z+6.6,iron);
      b.railing(end+.8,z+.4,end+.8,z+6.6,y,steel);
      b.box(east-.6,y,z+1,east+.2,y+2.6,z+2.8,air);
      for(let step=0;step<20;step++){
        const top=y-step*.2;
        b.box(east,top-.4,z+2+step*.4,east+1.4,top,z+2.4+step*.4,steel);
      }
      b.beam([end+.6,y+1,z+2],[end+.6,y-3,z+10],.2,iron);
    }
    if(cafe && level===0) {
      const counter=deep?south-3:z+1.6;
      b.box(x+.6,y,counter,x+4.6,y+1,counter+.8,walnut);
      b.box(x+.4,y+1,counter-.2,x+4.8,y+1.2,counter+1,stone);
      for(let i=1;i<4;i++) {
        b.post(x+i,y+1.2,counter+.4,y+1.6,.6,oak);
        b.post(x+i,y+1.6,counter+.4,y+1.8,.4,cream);
      }
      table(b,east-2.6,y,south-3,2.4,false);
      if(wide&&deep) table(b,east-3,y,z+3,3,false);
    } else if(market){
      rug(b,east-5,y,south-5,4,3,red);
      lounge(b,east-4.6,y,south-4,slate);
      if(wide) table(b,east-3,y,z+3);
    } else if(purpose==='loft' || purpose==='gallery') {
      if(wide) {
        table(b,east-3,y,z+3.2,3,true,true);
        b.box(east-5.4,y,z+6,east-.4,y+3.6,z+6.2,cream);
        b.box(east-4.8,y+1.2,z+5.8,east-1,y+2.8,z+6,stone);
      }
      if(south-z>10) lounge(b,x+1,y,south-4,[mint,slate,terracotta][id%3]);
      if(east-x>=10 && south-z>=14) table(b,east-3,y,south-5,3);
    } else {
      for(let i=x+1;i<east-2;i+=4) crate(b,i,y,south-3);
      if(wide) table(b,east-3.6,y,z+2.8,3.2,false);
    }
    for(let i=x+5.6;i<east-2;i+=5.6) {
      b.box(i,y+3.4,z,i+.4,y+3.8,south,walnut);
      for(let j=z+4;j<south-3;j+=6) b.post(i+.2,y,j,y+3.6,.4,iron);
    }
  }
  if(purpose==='fish'||purpose==='sail') {
    for(let line=x;line<east;line+=1.6) b.box(line,roof,z,line+1.4,roof+.2,south,mint);
  }
  b.box(east-3,roof,z+1,east-1,roof+1,z+2.6,slate);
  for(let i=0;i<4;i++) b.box(east-2.8+i*.4,roof+1,z+1.2,east-2.6+i*.4,roof+1.2,z+2.4,iron);
}

export function tank(b:CityBuilder) {
  for(const x of [30,34]) for(const z of [49,53]){
    b.post(x,18.2,z,21,.4,walnut);
    b.beam([x,18.4,z],[64-x,20.6,z],.2,oak);
    b.beam([x,18.4,z],[x,20.6,102-z],.2,oak);
  }
  b.box(29.6,20.8,48.6,34.4,21,53.4,walnut);
  for(let i=-11;i<11;i++) for(let j=-11;j<11;j++) {
    const radius=Math.hypot(i+.5,j+.5);
    if(radius>11) continue;
    const a=32+i*.2,c=51+j*.2;
    if(radius>=9){
      b.box(a,21,c,a+.2,24,c+.2,(i+j)%3?oak:walnut);
      for(const y of [21.2,22.6,23.8]) b.box(a,y,c,a+.2,y+.2,c+.2,iron);
    }
    const y=snap(24.2-radius*.02);
    b.box(a,y-.4,c,a+.2,y,c+.2,tile);
  }
}

export function lanterns(b:CityBuilder,x:number,z:number,east:number,south:number,y:number) {
  const count=Math.max(2,Math.round(Math.hypot(east-x,south-z)/2.4));
  let previous:[number,number,number]=[x,y,z];
  for(let i=1;i<=count;i++){
    const t=i/count, a=x+t*(east-x),c=z+t*(south-z),h=y-.8*Math.sin(t*Math.PI);
    b.beam(previous,[a,h,c],.2,iron);
    previous=[a,h,c];
    if(i===count) continue;
    b.post(a,h-1.4,c,h,.2,brass);
    b.post(a,h-1.2,c,h-.2,.6,red);
    b.post(a,h-1,c,h-.4,.8,red);
    b.post(a,h-1.2,c,h-1,.4,light);
    b.post(a,h-1.6,c,h-1.2,.2,red);
  }
}

export function gate(b:CityBuilder,lot:Parcel) {
  b.floor(lot,0,stone);
  for(const [a,c,e,d] of [[80,24,112,28],[80,42,112,46],[80,28,86,42],[106,28,112,42],[100,38,106,42]]){
    for(const y of [9.2,13.2]) {
      b.box(a,y-.4,c,e,y,d,walnut);
      b.box(a,y-.6,c,e,y-.4,d,red);
    }
    for(let i=a+.4;i<e;i+=3.8) for(const j of [c+.4,d-.4]){
      b.post(i,5.2,j,13.2,.6,red);
      for(const y of [8.2,12.2]) {
        b.post(i,y,j,y+.4,1,brass);
        b.post(i,y+.4,j,y+.6,1.6,mint);
      }
    }
    // Kicked corners, jade tile courses and a raised, brass-capped ridge.
    const horizontal=e-a>d-c;
    for(let i=-4;i<Math.round((e-a)*5)+4;i++) for(let j=-4;j<Math.round((d-c)*5)+4;j++){
      const h=horizontal?j:i, width=(horizontal?d-c:e-a)*5;
      const along=horizontal?i:j, run=(horizontal?e-a:d-c)*5;
      const ridge=1-Math.abs(h+.5-width/2)/(width/2+4);
      const kick=Math.max(0,5-Math.min(along,run-along))**2*.012;
      const top=snap(Math.min(16.2,13.6+ridge*(horizontal?1.6:1.2)+kick));
      b.box(a+i*.2,top-.4,c+j*.2,a+i*.2+.2,top,c+j*.2+.2,ridge>.94?brass:along%5===0?slate:mint);
    }
  }
  for(const side of [80,111.6]){
    for(const z of [24,40]) b.box(side,5.2,z,side+.4,12.8,z+6,cream);
    b.box(side,9.2,30,side+.4,12.8,40,cream);
    for(let z=30;z<40;z+=2) b.box(side,10,z,side+.4,12,z+1.4,warm);
  }
  for(const end of [24,45.6]) {
    b.box(80,5.2,end,112,12.8,end+.4,cream);
    for(let i=81;i<=109;i+=4){
      b.box(i,10,end,i+2,12,end+.4,warm);
      b.box(i+.8,10,end,i+1,12,end+.4,red);
      if(i!==93&&i!==97) b.box(i,6.2,end,i+2,8,end+.4,smoked);
    }
    b.arch(96,5.2,end+.2,3,2.2,false,.8,red);
  }
  for(const x of [80,108]) b.stairs(x+.4,5.2,34,oak);
  for(const z of [28,42]){
    b.railing(86,z,106,z,9.2,red);
    lanterns(b,80,z,112,z,9);
    for(const x of [89,102]) table(b,x,5.2,z===28?26:44,3.2,false);
  }
  for(const x of [86,106]) b.railing(x,28,x,42,9.2,red);
  for(const x of [100,106]) for(const z of [38,42]) b.post(x,5.2,z,9.2,.6,red);
  b.box(100,5.2,40,105,6.2,41.2,walnut);
  b.box(99.8,6.2,39.8,105.2,6.4,41.4,stone);
  for(const x of [101,102,103,104]) b.post(x,6.4,40.4,6.8,.6,oak);
  for(const z of [14,20,34,39]) lanterns(b,z<28?145:148,z,z<28?150:152,z,12);
  for(const z of [16,22,34,40]) lanterns(b,161,z,167,z,11);
  for(const x of [137,144,170,176,182]) lanterns(b,x,27.6,x,32.4,11);
}
