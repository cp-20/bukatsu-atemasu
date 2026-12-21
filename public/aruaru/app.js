import { mount } from './thread.js';
import { sendLink, shareUrl } from '../sharing.js';
import { initAnalytics, trackCommunity } from '../analytics.js';

initAnalytics('aruaru');
const root = document.getElementById('thread');
const via = new URLSearchParams(location.search).get('via');
if (via === 'native' || via === 'copy') document.querySelector('.post-page .btn').href = shareUrl('/#play', via);
mount(root, {
  title: document.querySelector('h1').textContent,
  postId: Number(root.dataset.post), sendLink, track: trackCommunity,
});
