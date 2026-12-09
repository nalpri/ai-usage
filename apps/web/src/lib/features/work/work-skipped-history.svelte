<script lang="ts">
  // The Work views that draw from the served task pages state the history entries those pages
  // could not read, in these words: a view that drops the count presents a partial history as complete.
  let { count }: { count: number } = $props();
</script>

{#if count > 0}
  <p>
    {count}
    {count === 1 ? 'history entry could not be read and is' : 'history entries could not be read and are'}
    not shown.
  </p>
{/if}
