/* Muse 3D Motion — Nexaflow. CSS 3D + IntersectionObserver, sem
   biblioteca e sem WebGL. O chat do hero é uma demonstração animada
   de exemplo (não é atendimento real). Respeita movimento reduzido
   e aparelho fraco: nesse caso tudo aparece parado e completo. */
(function(){
"use strict";
var reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
var weak = (navigator.hardwareConcurrency||8) <= 2 ||
           (navigator.deviceMemory||8) <= 2 ||
           (navigator.connection && navigator.connection.saveData);
var root = document.documentElement;
root.classList.add("js-motion");
if (weak || reduced) root.classList.add("motion-lite");

/* ----- Chat vivo demonstrativo: mensagens em sequência, em loop
       só enquanto está na tela. Sem animação, mostra tudo de uma vez. */
function chatVivo(){
  var box = document.querySelector(".hero-chat");
  if (!box) return;
  var bubbles = Array.prototype.slice.call(box.querySelectorAll(".bubble"));
  var typing = box.querySelector(".typing");
  if (reduced || weak){
    bubbles.forEach(function(b){ b.classList.add("on"); });
    return;
  }
  var timers = [], running = false;
  function clearAll(){ timers.forEach(clearTimeout); timers = []; }
  function cycle(){
    if (!running) return;
    bubbles.forEach(function(b){ b.classList.remove("on"); });
    if (typing) typing.classList.remove("on");
    var t = 500;
    bubbles.forEach(function(b){
      var isAgent = b.classList.contains("agent");
      if (isAgent && typing){
        timers.push(setTimeout(function(){
          if (!running) return;
          b.parentNode.insertBefore(typing, b);
          typing.classList.add("on");
        }, t));
        t += 950;
      }
      timers.push(setTimeout(function(){
        if (!running) return;
        if (typing) typing.classList.remove("on");
        b.classList.add("on");
      }, t));
      t += isAgent ? 2100 : 1500;
    });
    timers.push(setTimeout(cycle, t + 2600));
  }
  if ("IntersectionObserver" in window){
    new IntersectionObserver(function(es){
      es.forEach(function(e){
        if (e.isIntersecting && !running){ running = true; cycle(); }
        if (!e.isIntersecting && running){
          running = false; clearAll();
          bubbles.forEach(function(b){ b.classList.add("on"); });
          if (typing) typing.classList.remove("on");
        }
      });
    }, {threshold:.25}).observe(box);
  } else { running = true; cycle(); }

  /* profundidade leve seguindo o ponteiro (só aparelho capaz) */
  box.addEventListener("pointermove", function(e){
    var r = box.getBoundingClientRect();
    var x = (e.clientX - r.left) / r.width - .5;
    var y = (e.clientY - r.top) / r.height - .5;
    box.style.setProperty("--hry", (x * 5).toFixed(2) + "deg");
    box.style.setProperty("--hrx", (-y * 4).toFixed(2) + "deg");
  }, {passive:true});
  box.addEventListener("pointerleave", function(){
    box.style.setProperty("--hry", "0deg");
    box.style.setProperty("--hrx", "0deg");
  }, {passive:true});
}

/* ----- Tilt 3D nos cards (funcionários por nicho e passos) ----- */
function tilt(sel){
  if (reduced || weak) return;
  document.querySelectorAll(sel).forEach(function(c){
    c.addEventListener("pointermove", function(e){
      var r = c.getBoundingClientRect();
      var x = (e.clientX - r.left) / r.width - .5;
      var y = (e.clientY - r.top) / r.height - .5;
      c.style.setProperty("--ry", (x * 9).toFixed(2) + "deg");
      c.style.setProperty("--rx", (-y * 7).toFixed(2) + "deg");
      c.classList.add("motion-tilt");
    }, {passive:true});
    function out(){ c.classList.remove("motion-tilt"); }
    c.addEventListener("pointerleave", out, {passive:true});
    c.addEventListener("pointerup", out, {passive:true});
  });
}

/* ----- Revelação ao rolar ----- */
function revelar(){
  var els = document.querySelectorAll(
    ".lead-card,.chat-demo,.card,.func-card,.preco-card,.faq details,.cta-band,.section-head");
  if (reduced || !("IntersectionObserver" in window)){
    els.forEach(function(el){ el.classList.add("motion-in"); });
    return;
  }
  var io = new IntersectionObserver(function(es){
    es.forEach(function(e){
      if (e.isIntersecting){ e.target.classList.add("motion-in"); io.unobserve(e.target); }
    });
  }, {threshold:.12, rootMargin:"0px 0px -4% 0px"});
  els.forEach(function(el, i){
    el.classList.add("motion-reveal");
    el.style.setProperty("--i", i % 4);
    io.observe(el);
  });
}

document.addEventListener("DOMContentLoaded", function(){
  chatVivo();
  tilt(".func-card");
  revelar();
});
})();
