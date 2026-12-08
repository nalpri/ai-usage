<script lang="ts">
  import { cx } from '@ai-usage/design-system/css';
  import {
    buttonSizeLg,
    buttonSizeSm,
    commandButton,
    dangerButton,
    dangerSolidButton,
    filterTextButton,
    ghostButton,
    pendingButton,
    themeToggleButton,
  } from '../../components/button';
  import type { ButtonProps, ButtonVariant } from './button';

  let {
    ariaLabel,
    children,
    class: className,
    disabled = false,
    href,
    onclick,
    pending = false,
    size = 'default',
    title,
    type = 'button',
    variant = 'secondary',
  }: ButtonProps = $props();

  const VARIANT_CLASS: Record<ButtonVariant, string> = {
    danger: dangerButton,
    dangerSolid: dangerSolidButton,
    icon: themeToggleButton,
    primary: commandButton,
    quiet: filterTextButton,
    secondary: ghostButton,
  };
  const SIZE_CLASS = {
    default: undefined,
    lg: buttonSizeLg,
    sm: buttonSizeSm,
  } as const;

  const classes = $derived(cx(VARIANT_CLASS[variant], SIZE_CLASS[size], pending && pendingButton, className));
</script>

{#if href}
  <a
    aria-disabled={pending || undefined}
    aria-label={ariaLabel}
    class={classes}
    data-pending={pending || undefined}
    {href}
    {onclick}
    {title}
  >
    {@render children()}
  </a>
{:else}
  <button
    aria-label={ariaLabel}
    class={classes}
    data-pending={pending || undefined}
    {disabled}
    {onclick}
    {title}
    {type}
  >
    {@render children()}
  </button>
{/if}
