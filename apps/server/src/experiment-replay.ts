import { writeFile } from 'node:fs/promises';

import type { CompiledDesign, Environment, ExperimentOperation, ExperimentProgram, SimulationResult } from '@repo/types';

interface ReplayAttempt {
    design: CompiledDesign;
    environment: Environment;
    program: ExperimentProgram;
    simulation: SimulationResult;
    summary: string;
    diagnosis: string;
}

function flatten(operations: ExperimentOperation[]): ExperimentOperation[] {

    return operations.flatMap((op) => (op.type === 'repeat' ? Array.from({ length: op.count }, () => flatten(op.operations)).flat() : [op]));
}

function recording({ design, environment, program, simulation, summary, diagnosis }: ReplayAttempt) {

    const operations = flatten(program.operations);

    const parts = design.parts.map(({ id, mesh, motion }) => ({ id, mesh, motion }));

    const spawned = operations.filter((op) => op.type === 'spawn');

    const phases = simulation.phases?.map(({ endStep }, i) => {

        const op = operations[i];

        return { endStep, label: op ? [op.type, 'partId' in op ? op.partId : 'jointId' in op ? op.jointId : ''].join(' ') : '' };
    });

    const { timeStep } = simulation.config;

    const stride = Math.max(1, Math.floor(1 / 60 / timeStep));

    const frames = simulation.frames
        .filter(({ step }, i) => step % stride === 0 || i === simulation.frames.length - 1)
        .map(({ step, transforms, forces }) => ({ step, transforms, forces }));

    if (!frames.length) throw new Error('Cannot replay an empty recording.');

    return { parts, spawned, fixtures: environment.objects, frames, phases, timeStep, summary, diagnosis };
}

export async function writeReplay(path: string, attempts: ReplayAttempt[]): Promise<void> {

    if (!attempts.length) throw new Error('A replay needs at least one recorded attempt.');

    const payload = JSON.stringify(attempts.map(recording)).replaceAll('<', '\\u003c');

    await writeFile(path, page + '<script type="application/json" id="data">' + payload + '</script><script>' + player + '</script>');
}

const page = `<!doctype html>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>TendonAI · Experiment replay</title>
<style>
*{box-sizing:border-box}
body{margin:0;font:14px/1.5 system-ui;color:var(--foreground,#51627a)}
main{max-width:980px;margin:auto}header,footer,.playback{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
header{margin-bottom:10px;justify-content:space-between}
strong{font-size:11px;text-transform:uppercase;letter-spacing:1.3px}
button,select{background:#233449;color:#f5fbff;border:1px solid #8797aa55;border-radius:8px;font:inherit;padding:6px 10px;cursor:pointer}
button:hover,select:hover{background:#30516a}
section{position:relative;background:radial-gradient(ellipse at 48% 40%,#223951,#0b1524);border-radius:16px;overflow:hidden;color:#f4faff}
canvas{display:block;width:100%;height:clamp(335px,56vw,500px);touch-action:none;cursor:grab}
canvas:active{cursor:grabbing}
.overlay,footer{position:absolute;left:16px;right:16px;pointer-events:none;display:flex;justify-content:space-between;gap:8px;text-shadow:0 1px 5px #071323}
.overlay{top:12px;color:#7ce6ce;font-weight:600}footer{bottom:12px;font-size:12px}
#forces{max-width:60%;text-align:right;font-variant-numeric:tabular-nums}
.playback{margin-top:10px}input{flex:1;min-width:80px;accent-color:#249ff0}
#clock{font:12px ui-monospace,monospace}#toggle{min-width:65px}
article{border-top:1px solid #8090a64d;padding-top:10px;margin-top:12px}
p{margin:4px 0;white-space:pre-wrap;overflow-wrap:anywhere;max-height:160px;overflow:auto}
</style>
<main><header><strong>TendonAI · Simulation</strong><select id="attempt" aria-label="Select attempt"></select></header>
<section><canvas id="view" aria-label="Animated 3D assembly. Drag to orbit and scroll to zoom."></canvas>
<div class="overlay"><span id="phase"></span><span id="forces"></span></div>
<footer><span id="hint">Drag to orbit · Scroll to zoom</span><span id="clock"></span></footer></section>
<div class="playback"><button id="toggle">Pause</button><input id="seek" type="range" min="0" step="1" value="0" aria-label="Replay frame">
<select id="speed" aria-label="Playback speed"><option value=".1">0.1×</option><option value=".5">0.5×</option><option selected value="1">1×</option><option value="2">2×</option></select>
<button id="reset">Fit</button></div>
<article><strong>Evidence</strong><p id="summary"></p></article>
<article id="details"><strong>Diagnosis</strong><p id="diagnosis"></p></article></main>`;

const player = `
const el = id => document.getElementById(id);
const runs = JSON.parse(el('data').textContent);
const canvas = el('view'), gl = canvas.getContext('webgl2',{antialias:true});
if(!gl) {
    el('hint').textContent='Open in a WebGL 2 browser for 3D playback.';
    el('summary').textContent=runs.map(r=>r.summary).join(' · ');
    throw Error('WebGL 2 unavailable');
}
const shader = (type, source) => {
    const handle=gl.createShader(type);
    gl.shaderSource(handle, source);
    gl.compileShader(handle);
    if(!gl.getShaderParameter(handle,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(handle));
    return handle;
};
const pipeline=gl.createProgram();
gl.attachShader(pipeline,shader(gl.VERTEX_SHADER,\`#version 300 es
layout(location=0) in vec3 point;
uniform vec3 offset,center,axisX,axisY,scale;
uniform vec4 q;
out vec3 world;
void main(){
    world=point+2.*cross(q.xyz,cross(q.xyz,point)+q.w*point)+offset;
    vec3 p=world-center;
    gl_Position=vec4(vec3(dot(p,axisX),dot(p,axisY),-dot(p,cross(axisX,axisY)))*scale,1.);
}\`));
gl.attachShader(pipeline,shader(gl.FRAGMENT_SHADER,\`#version 300 es
precision highp float;
in vec3 world;
uniform vec3 tint;
out vec4 color;
void main(){
    vec3 n=normalize(cross(dFdx(world),dFdy(world)));
    float light=.67+.38*dot(n,normalize(vec3(-.5,1.,.6)));
    color=vec4(tint*light+.06*max(n.y,0.),1.);
}\`));
gl.linkProgram(pipeline);
if(!gl.getProgramParameter(pipeline,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(pipeline));
gl.useProgram(pipeline);
gl.enable(gl.DEPTH_TEST);
const uniforms=Object.fromEntries(['offset','center','axisX','axisY','scale','q','tint'].map(k=>[k,gl.getUniformLocation(pipeline,k)]));
const xyz=({x,y,z})=>[x,y,z];
function box({x,y,z}){
    const vertices=Array.from({length:8},(_,i)=>({x:i&1?x/2:-x/2,y:i&2?y/2:-y/2,z:i&4?z/2:-z/2}));
    const triangles=[[0,1,3,2],[4,5,7,6],[0,1,5,4],[2,3,7,6],[0,2,6,4],[1,3,7,5]].flatMap(([a,b,c,d])=>[[a,b,c],[a,c,d]]);
    return {vertices,triangles};
}
function sphere(radius){
    const vertices=[],triangles=[];
    for(let i=0;i<=16;i++)for(let j=0;j<=32;j++){
        const a=i*Math.PI/16,b=j*Math.PI/16,k=vertices.length;
        vertices.push({x:radius*Math.sin(a)*Math.cos(b),y:radius*Math.cos(a),z:radius*Math.sin(a)*Math.sin(b)});
        if(i&&j)triangles.push([k,k-1,k-34],[k,k-34,k-33]);
    }
    return {vertices,triangles};
}
let bodies=[],run,frames,center,radius,azimuth,elevation,zoom,playing=true,time=0,last=0;
function add(id,mesh,tint,fixture){
    const vertices=gl.createBuffer(),indices=gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER,vertices);
    gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(mesh.vertices.flatMap(xyz)),gl.STATIC_DRAW);
    const faces=mesh.triangles.flat();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,indices);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,new Uint32Array(faces),gl.STATIC_DRAW);
    bodies.push({id,vertices,indices,count:faces.length,tint,fixture,mesh});
}
function fit(){
    azimuth=.4; elevation=.66; zoom=1;
    const low=[Infinity,Infinity,Infinity],high=low.map(v=>-v);
    for(const body of bodies){
        if(body.fixture)continue;
        const pose=frames[0].transforms[body.id];
        if(!pose)continue;
        const {x:a,y:b,z:c,w:d}=pose.rotation;
        for(const {x,y,z} of body.mesh.vertices){
            const u=2*(b*z-c*y),v=2*(c*x-a*z),w=2*(a*y-b*x);
            const rotated=[x+d*u+b*w-c*v,y+d*v+c*u-a*w,z+d*w+a*v-b*u];
            xyz(pose.position).forEach((p,i)=>{
                low[i]=Math.min(low[i],p+rotated[i]);high[i]=Math.max(high[i],p+rotated[i]);
            });
        }
    }
    center=low.map((v,i)=>(v+high[i])/2);
    radius=Math.max(.001,Math.hypot(...low.map((v,i)=>high[i]-v))*.56);
}
function select(index){
    for(const b of bodies){gl.deleteBuffer(b.vertices);gl.deleteBuffer(b.indices)}
    bodies=[];run=runs[index];frames=run.frames;time=0;
    el('summary').textContent=run.summary;
    el('diagnosis').textContent=run.diagnosis;
    el('details').hidden=!run.diagnosis;
    el('seek').max=frames.length-1;
    run.parts.forEach(({id,mesh,motion},i)=>add(id,mesh,motion==='fixed'?[.48,.57,.7]:[[.24,.62,1],[.25,.84,.75],[.56,.68,.97]][i%3]));
    run.spawned.forEach(({partId,size})=>add(partId,box(size),[1,.66,.16]));
    const unsupported=[];
    for(const {id,shape,transform} of run.fixtures){
        const mesh=shape.type==='box'?box(shape.size):shape.type==='sphere'?sphere(shape.radius):shape.mesh;
        if(mesh)add(id,mesh,[.26,.34,.45],transform);
        else unsupported.push(id);
    }
    el('hint').textContent=unsupported.length?'Hidden hulls: '+unsupported.join(', '):'Drag to orbit · Scroll to zoom';
    fit();play(true);
}
function draw(frame){
    gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
    const s=Math.sin(azimuth),c=Math.cos(azimuth),h=Math.sin(elevation),k=Math.cos(elevation);
    gl.uniform3f(uniforms.axisX,c,0,-s);
    gl.uniform3f(uniforms.axisY,-s*h,k,-c*h);
    gl.uniform3fv(uniforms.center,center);
    const span=Math.min(canvas.width,canvas.height)*zoom/radius;
    gl.uniform3f(uniforms.scale,span/canvas.width,span/canvas.height,1/(radius*30));
    for(const body of bodies){
        const pose=body.fixture||frame.transforms[body.id];
        if(!pose)continue;
        gl.uniform3fv(uniforms.offset,xyz(pose.position));
        gl.uniform4fv(uniforms.q,[...xyz(pose.rotation),pose.rotation.w]);
        gl.uniform3fv(uniforms.tint,body.tint);
        gl.bindBuffer(gl.ARRAY_BUFFER,body.vertices);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0,3,gl.FLOAT,false,0,0);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,body.indices);
        gl.drawElements(gl.TRIANGLES,body.count,gl.UNSIGNED_INT,0);
    }
}
function play(on){playing=on;el('toggle').textContent=on?'Pause':'Play'}
runs.forEach((_,i)=>el('attempt').add(new Option('Recording '+(i+1)+' of '+runs.length,i)));
el('attempt').onchange=e=>select(+e.target.value);
el('attempt').value=runs.length-1;
select(runs.length-1);
el('reset').onclick=fit;
el('toggle').onclick=()=>play(!playing);
el('seek').oninput=e=>{play(false);time=frames[+e.target.value].step*run.timeStep};
let drag;
canvas.onpointerdown=e=>{canvas.setPointerCapture(e.pointerId);drag=e};
canvas.onlostpointercapture=()=>drag=null;
canvas.onpointermove=e=>{
    if(!drag)return;
    azimuth-=(e.clientX-drag.clientX)*.01;
    elevation=Math.max(-1.5,Math.min(1.5,elevation+(e.clientY-drag.clientY)*.01));drag=e;
};
canvas.onwheel=e=>{e.preventDefault();zoom=Math.max(.1,Math.min(10,zoom*Math.exp(-e.deltaY*.001)))};
new ResizeObserver(()=>{
    canvas.width=canvas.clientWidth*Math.min(devicePixelRatio,2);
    canvas.height=canvas.clientHeight*Math.min(devicePixelRatio,2);
    gl.viewport(0,0,canvas.width,canvas.height);
}).observe(canvas);
function animate(now){
    const duration=frames.at(-1).step*run.timeStep;
    if(playing){
        time+=Math.min(.1,(now-last)/1000)*Number(el('speed').value);
        if(time>duration+.5)time=0;
    }
    last=now;
    const i=time>=duration ? frames.length-1 : Math.min(frames.length-1,Math.round(time/(run.timeStep*(frames[1]?.step||1))));
    const frame=frames[i];
    el('seek').value=i;
    el('clock').textContent=(frame.step*run.timeStep).toFixed(2)+' / '+duration.toFixed(2)+' s';
    el('phase').textContent=run.phases?.find(p=>p.endStep>=frame.step)?.label||'Playback';
    el('forces').textContent=Object.entries(frame.forces||{}).map(([k,v])=>k+' '+v.toFixed(2)+' N').join(' · ');
    draw(frame);
    requestAnimationFrame(animate);
}
requestAnimationFrame(animate);
`;
