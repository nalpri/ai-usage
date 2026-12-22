<script lang="ts">
  import type { ShellIconName } from './navigation';

  let { name, size = 18 }: { name: ShellIconName; size?: number } = $props();
</script>

<svg
  aria-hidden="true"
  fill="none"
  height={size}
  stroke="currentColor"
  stroke-linecap="round"
  stroke-linejoin="round"
  stroke-width="1.6"
  style="flex-shrink: 0"
  viewBox="0 0 24 24"
  width={size}
  xmlns="http://www.w3.org/2000/svg"
>
  {#if name === 'overview'}
    <rect height="9" rx="1" width="7" x="3" y="3"></rect>
    <rect height="5" rx="1" width="7" x="14" y="3"></rect>
    <rect height="9" rx="1" width="7" x="14" y="12"></rect>
    <rect height="5" rx="1" width="7" x="3" y="16"></rect>
  {:else if name === 'observatory'}
    <!-- A telescope on its tripod: looking across the whole history, not the dashboard tiles. -->
    <path d="M3 13.5 15.5 7l2 4L5 17.5z"></path>
    <path d="m17 6.2 2.6-1.4 2 4L19 10.2"></path>
    <path d="M11 14.4 8 21M11 14.4l3 6.6"></path>
  {:else if name === 'work'}
    <rect height="14" rx="2" width="18" x="3" y="7"></rect>
    <path d="M8 7V4h8v3M3 12h18M10 12v3h4v-3"></path>
  {:else if name === 'campaigns'}
    <path d="M4 4v16M4 7h15M8 12h9M12 17h9M8 7v5M12 12v5"></path>
  {:else if name === 'sessions'}
    <path d="M8 6h13M8 12h13M8 18h13"></path>
    <path d="M3.5 6h.01M3.5 12h.01M3.5 18h.01"></path>
  {:else if name === 'breakdown'}
    <path d="M21.2 15.9A10 10 0 1 1 8 2.8"></path>
    <path d="M22 12A10 10 0 0 0 12 2v10z"></path>
  {:else if name === 'quotas'}
    <path d="M4 18a10 10 0 1 1 16 0H4Z"></path>
    <path d="m12 13 5-5M6 12h1m5-6v1m5 5h1"></path>
    <circle cx="12" cy="13" r="1.5"></circle>
  {:else if name === 'skills'}
    <path d="m11.3 3.2-1.6 4.6-4.6 1.6 4.6 1.6 1.6 4.6 1.6-4.6 4.6-1.6-4.6-1.6z"></path>
    <path d="M18 14.5V19M20.2 16.8h-4.4"></path>
    <path d="M5.5 15.5V19M7.2 17.2H3.8"></path>
  {:else if name === 'sync'}
    <path d="M3 12a9 9 0 0 1 15.3-6.4L21 8"></path>
    <path d="M21 3v5h-5"></path>
    <path d="M21 12a9 9 0 0 1-15.3 6.4L3 16"></path>
    <path d="M3 21v-5h5"></path>
  {:else if name === 'delegation'}
    <!-- One caller handing a bounded task to one of several routes: a node fanning out to three. -->
    <circle cx="5" cy="12" r="2.5"></circle>
    <circle cx="19" cy="5" r="2.5"></circle>
    <circle cx="19" cy="12" r="2.5"></circle>
    <circle cx="19" cy="19" r="2.5"></circle>
    <path d="M7.5 12h9M7.3 11 16.6 6M7.3 13l9.3 5"></path>
  {:else}
    <ellipse cx="12" cy="5.5" rx="8" ry="3"></ellipse>
    <path d="M4 5.5v13c0 1.7 3.6 3 8 3s8-1.3 8-3v-13"></path>
    <path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"></path>
  {/if}
</svg>
