<script lang="ts">
  // Every Work view that shows task history states, in these words, the history entries its answer
  // could not read (the served task pages for the list and the Timeline, the task's own answer for
  // the detail): a view that drops the count presents a partial history as complete.
  let { count }: { count: number } = $props();
</script>

{#if count > 0}
  <p>
    {count}
    {count === 1 ? 'history entry could not be read and is' : 'history entries could not be read and are'}
    not shown.
  </p>
{/if}
