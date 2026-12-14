export const carveCount = 16;
export const smokeVertex = /* glsl */ `
  attribute vec4 emission;
  attribute vec4 drift;
  uniform float clock;
  varying vec3 world;
  varying vec4 cloud;
  varying vec2 local;
  void main() {
    float age = clock - emission.w;
    float life = age / drift.w;
    if (life < 0. || life >= 1.) { gl_Position = vec4(2.,2.,2.,1.); return; }
    vec3 center = emission.xyz + vec3(drift.x+age*.46, drift.z<0. ? 3.5 : 1.4, drift.y) * age;
    float radius = abs(drift.z) * (.42 + 1.42 * sqrt(life));
    vec2 offset = position.xy * radius * vec2(1.18,1.);
    world = center + vec3(vec4(offset, 0., 0.) * viewMatrix);
    vec4 view = viewMatrix * vec4(world, 1.);
    cloud = vec4(life, -view.z, float(gl_InstanceID)*.317, sign(drift.z)*radius);
    local = position.xy;
    gl_Position = projectionMatrix * view;
  }
`;

export const smokeFragment = /* glsl */ `
  uniform sampler2D density;
  uniform sampler2D sceneDepth;
  uniform vec2 inverseSize;
  uniform vec2 clipping;
  uniform vec4 starts[${carveCount}];
  uniform vec4 ends[${carveCount}];
  uniform int activeCount;
  varying vec3 world;
  varying vec4 cloud;
  varying vec2 local;
  void main() {
    float r2 = dot(local,local);
    if (r2 > 1. || cloud.y <= 3.5) discard;
    float depth = texture2D(sceneDepth, gl_FragCoord.xy * inverseSize).x;
    float distanceToSurface = clipping.x / (1. - depth * clipping.y) - cloud.y;
    if (distanceToSurface < 0.) discard;
    float fade = smoothstep(3.5, 7.+abs(cloud.w)*.32, cloud.y) * smoothstep(0.,1.1,distanceToSurface);
    float life = cloud.x;
    vec2 coord = local * .34 + vec2(cloud.z, life * .16);
    float noise = texture2D(density,coord).r;
    float turbulence = texture2D(density,coord*2.3 - vec2(life*.2,0.)).r;
    float thickness = max(0., 1. - r2 + (noise-.5)*.64);
    float remaining = 1.;
    float edge = 0.;
    // Test the capsule against a short ray through this slice of the cloud.
    // A center-plane test alone misses events inside the front or rear lobe.
    vec3 ray = normalize(cameraPosition-world);
    float halfDepth = sqrt(thickness)*abs(cloud.w)*.83;
    for (int i=0; i<${carveCount}; i++) {
      if (i >= activeCount) break;
      vec3 path = ends[i].xyz - starts[i].xyz;
      vec3 delta = world - starts[i].xyz;
      vec3 projected = path - ray*dot(path,ray);
      float closest = clamp(dot(delta,projected)/max(dot(projected,projected),.0001),0.,1.);
      delta -= ray*clamp(dot(delta-closest*path,ray),-halfDepth,halfDepth);
      float along = clamp(dot(delta,path)/max(dot(path,path),.0001),0.,1.);
      float d = length(delta - along*path) / max(.001, starts[i].w);
      d += (noise-.5)*.29 + (turbulence-.5)*.17;
      remaining = min(remaining, smoothstep(.84,1.03,d));
      edge = max(edge, (1.-smoothstep(.0,.16,abs(d-1.065))) * ends[i].w);
    }
    float opacity = min(.68,thickness*(.44+.58*turbulence)*smoothstep(.08,.72,noise));
    opacity *= fade * remaining * smoothstep(0.,.055,life) * (1.-smoothstep(.34,1.,life));
    float light = clamp(.54 + local.y*.28 - local.x*.17 + (noise-.5)*.95,0.,1.);
    vec3 tint = mix(vec3(.058,.054,.051),vec3(.66,.597,.48),light);
    float sun = texture2D(density,coord+vec2(.019,.028)).r;
    tint *= clamp(1.+(noise-sun)*2.,.4,1.35);
    if(cloud.w<0.) tint *= .075+.38*smoothstep(.27,.89,life);
    tint += vec3(5.6,1.63,.16)*edge*smoothstep(.19,.7,turbulence)+vec3(.62,.19,.04)*(1.-smoothstep(.04,.24,life));
    gl_FragColor = vec4(tint,opacity);
  }
`;

export const debrisVertex = /* glsl */ `
  uniform float clock;
  attribute vec4 emission;
  attribute vec2 impulse;
  varying vec3 tint; varying vec2 stoneUv;
  float random(float value) { return fract(sin(value)*43758.5453); }
  void main() {
    float age = clock-emission.w;
    float seed = float(gl_InstanceID)*.947 + emission.w;
    float life = age / (.56+random(seed+1.)*1.54);
    if (life < 0. || life > 1.) { gl_Position = vec4(2.,2.,2.,1.); return; }
    float angle = random(seed+2.)*6.283;
    bool spark = random(seed+3.) < .22;
    vec3 velocity = vec3(cos(angle),random(seed+4.)*1.6-.32,sin(angle))
      * (2.+random(seed+5.)*impulse.x);
    vec3 center = emission.xyz + velocity*age;
    center.y -= 9.5*age*age;
    float spin = angle + age * 9.;
    vec3 piece = position;
    piece.xz = mat2(cos(spin),-sin(spin),sin(spin),cos(spin))*piece.xz;
    piece *= (.036+.147*random(seed+6.)) * (1.-life*life);
    if (spark) piece = piece*.25 + (velocity-vec3(0.,19.*age,0.))*position.y*.035;
    vec4 view = viewMatrix * vec4(center+piece,1.);
    if (-view.z < 3.5 || center.y<0.) { gl_Position = vec4(2.,2.,2.,1.); return; }

    stoneUv = uv*.53+fract(seed);
    tint = spark ? vec3(18.,6.,.67)*(1.-life) : mix(vec3(1.),vec3(.47,1.22,1.68),impulse.y)
      *(.22+1.18*max(0.,normal.y*.7+normal.x*cos(spin)*.56+normal.z*sin(spin)*.56));
    gl_Position = projectionMatrix * view;
  }
`;

export const trailVertex = /* glsl */ `
  attribute vec4 beginning;
  attribute vec4 ending;
  attribute vec2 parameters;
  varying vec2 coordinate;
  varying vec3 color;
  varying float strength;
  varying float distanceFromEye;
  varying float cable;
  void main() {
    vec3 difference = ending.xyz - beginning.xyz;
    float span = max(.0001,length(difference));
    vec3 axis = difference/span;
    vec3 normal = cross(axis, cameraPosition-beginning.xyz);
    if (dot(normal,normal) < .00001) normal = cross(axis,vec3(0.,1.,.01));
    vec3 offset = normalize(normal)*position.x*beginning.w;
    vec3 center = mix(beginning.xyz, ending.xyz, uv.y);
    vec4 view = viewMatrix * vec4(center+offset,1.);
    distanceFromEye = -view.z;
    coordinate = vec2(position.x,uv.y*span);
    cable = parameters.x;
    strength = ending.w;
    color = parameters.x > .5 ? mix(vec3(.03,.9,1.),vec3(1.,.22,.045),clamp(parameters.y,0.,1.))
      : mix(vec3(1.,.41,.043),vec3(.02,.78,1.),parameters.y);
    gl_Position = projectionMatrix * view;
  }
`;

export const trailFragment = /* glsl */ `
  varying vec2 coordinate;
  varying vec3 color;
  varying float strength;
  varying float distanceFromEye;
  varying float cable;
  void main() {
    float x = abs(coordinate.x);
    float core = abs(x - cable*.32*abs(sin(coordinate.y*19.)));
    float beam = 1.-smoothstep(.04,.23,core);
    float halo = pow(max(0.,1.-x),2.);
    float alpha = strength * smoothstep(.28,1.25,distanceFromEye);
    gl_FragColor = vec4(color*(beam*9.+halo*2.)+vec3(beam*3.), alpha);
  }
`;

export const compositeFragment = /* glsl */ `
  uniform sampler2D city;
  uniform sampler2D dust;
  uniform sampler2D sceneDepth;
  uniform vec4 field;
  uniform vec2 clipping;
  uniform float aspect;
  uniform float charge;
  uniform float launchTime;
  uniform float clock;
  varying vec2 coord;
  vec3 viewPoint(vec2 uv) {
    float depth = clipping.x/(1.-texture2D(sceneDepth,uv).x*clipping.y);
    return vec3((uv-.5)*vec2(aspect,1.)*1.349,-1.)*depth;
  }
  // Short depth taps ground tires, boots, sills and rubble. Suppress silhouette
  // halos by rejecting samples beyond the local contact radius.
  float contactShadow(vec2 uv) {
    vec3 center = viewPoint(uv);
    vec3 normal = normalize(cross(dFdx(center),dFdy(center)));
    float radius = clamp(.32/-center.z,.002,.036);
    float shadow = 0.;
    vec2 delta = vec2(.897,.439);
    for(int i=0;i<8;i++) {
      vec3 gap = viewPoint(uv+delta*radius*(.23+.106*float(i))/vec2(aspect,1.))-center;
      float distanceSquared = dot(gap,gap);
      shadow += max(0.,dot(normal,gap)*inversesqrt(.0001+distanceSquared)-.14)
        *(1.-smoothstep(.04,.81,distanceSquared));
      delta = mat2(-.737,.676,-.676,-.737)*delta;
    }
    return 1.-min(.44,shadow*.23);
  }
  void main() {
    vec2 sampleUv = coord;
    float glow = 0.;
    if (field.z > 0.) {
      vec2 delta = (coord-field.xy)*vec2(aspect,1.);
      float radius = length(delta)/field.z;
      if (radius < 1.) {
        float depth = texture2D(sceneDepth,coord).x;
        float sceneDistance = clipping.x / (1.-depth*clipping.y);
        float visibility = smoothstep(field.w*.72,field.w,sceneDistance);
        float turn = (1.-radius)*(1.-radius)*(.7+charge*2.5)*visibility;
        float angle = atan(delta.y,delta.x) + turn;
        vec2 rotated = vec2(cos(angle)/aspect,sin(angle))*radius*field.z;
        sampleUv = clamp(field.xy+rotated,vec2(.001),vec2(.999));
        float spiral = sin(5.*angle+radius*16.-clock*7.);
        glow = visibility*(.38*pow(max(0.,spiral),5.)*(1.-radius)
          + .91*exp(-48.*abs(radius-.78)) + .35*exp(-7.*radius));
      }
    }
    vec3 sky = texture2D(city,sampleUv).rgb*contactShadow(sampleUv);
    // Premultiplied accumulation. Limit the entire cloud, even for coincident plumes.
    vec4 smoke = texture2D(dust,sampleUv);
    float opacity = min(.73,smoke.a);
    vec3 color = sky*(1.-opacity) + smoke.rgb * (opacity/max(.001,smoke.a));
    // A brief, local emission below the crosshair, before bloom and tone mapping.
    float launchAge = clock-launchTime;
    if (launchAge<.09) {
      vec2 delta = (coord-.5)*vec2(aspect,1.)-vec2(.22*min(1.,aspect/1.45),-.178);
      float flash = max(0.,1.-length(delta*vec2(1.,1.32))*9.);
      color += vec3(14.,5.1,.65)*flash*flash*exp(-launchAge*38.);
    }
    gl_FragColor = vec4(color + glow*vec3(.32,.85,1.),1.);

  }
`;

export const debrisFragment = /* glsl */ `
  uniform sampler2D rubble, relief, roughness;
  varying vec3 tint;
  varying vec2 stoneUv;
  void main(){
    vec3 stone = texture2D(rubble,stoneUv).rgb;
    vec3 detail = texture2D(relief,stoneUv).rgb*2.-1.;
    float shine = 1.-texture2D(roughness,stoneUv).g;
    gl_FragColor = vec4(tint.r>1.7 ? tint : tint*(stone*(.93+.64*detail.y)+shine*.12),1.);
  }
`;

export const fireVertex = /* glsl */ `
  attribute vec4 emission;
  attribute float radius;
  uniform float clock;
  varying vec2 local;
  varying vec3 burst;
  void main() {
    float age = clock-emission.w;
    if(age<0.||age>.94){gl_Position=vec4(2.,2.,2.,1.);return;}
    vec4 view = viewMatrix*vec4(emission.xyz+vec3(0.,age*radius*.62,0.),1.);
    burst = vec3(age,-view.z,float(gl_InstanceID)*.53);
    // Bound projected size for blasts just outside the exclusion radius.

    local = position.xy;
    view.xy += position.xy*min(radius*(.24+1.2*sqrt(age)),max(0.,-view.z-.9)*.61);
    view.z += min(radius*.25,1.1);
    gl_Position = projectionMatrix*view;
  }
`;

export const fireFragment = /* glsl */ `
  uniform sampler2D density;
  varying vec2 local;
  varying vec3 burst;
  void main(){
    float age=burst.x;
    if(burst.y<=3.5||dot(local,local)>1.) discard;
    vec2 drift = local*(.34-.19*age)+vec2(burst.z,-age*.19);
    float roll = texture2D(density,drift).r;
    float curl = texture2D(density,drift*2.93+roll*.18).r;
    float fleck = texture2D(density,drift*6.7+curl*.22).r;
    float heat = .9-length(local)+(roll-.5)*.91+(curl-.5)*.65+(fleck-.5)*.32-age*.66;
    float edge = (1.-smoothstep(.72,1.,length(local)))*smoothstep(.0,.34,heat);
    vec3 fire = mix(vec3(2.4,.107,.007),vec3(11.,1.72,.085),smoothstep(.1,.62,heat));
    fire += vec3(9.,8.,4.)*smoothstep(.64,1.04,heat);
    float fade = smoothstep(3.5,8.,burst.y)*(1.-smoothstep(.17,.94,age));
    gl_FragColor = vec4(fire,edge*fade);
  }
`;
