(function(){
  var els=document.querySelectorAll('.flow li, .wrap h2, .wrap .eyebrow, .grid > *, .photo, .list li, .tags');
  if(!('IntersectionObserver' in window)){return}
  var io=new IntersectionObserver(function(es){es.forEach(function(e){if(e.isIntersecting){e.target.classList.add('in');io.unobserve(e.target)}})},{threshold:.12});
  els.forEach(function(el,i){el.classList.add('fade');el.style.transitionDelay=(i%4)*70+'ms';io.observe(el)});
})();

(function(){var b=document.querySelector('.menu'),n=document.getElementById('mainnav');if(!b)return;
b.addEventListener('click',function(){var o=n.classList.toggle('open');b.setAttribute('aria-expanded',o)});
n.addEventListener('click',function(e){if(e.target.tagName==='A'){n.classList.remove('open');b.setAttribute('aria-expanded','false')}})})();
