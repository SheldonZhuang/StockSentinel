<template>
  <div class="not-found">
    <p class="code">404</p>
    <h1>{{ $t('notFound.title') }}</h1>
    <p class="desc">{{ $t('notFound.desc') }}</p>
    <router-link to="/" class="home-link">{{ $t('notFound.home') }}</router-link>
  </div>
</template>

<style scoped>
.not-found { text-align: center; padding: 80px 16px; }
.code { font-family: var(--font-num); font-size: 56px; color: var(--text-4); margin: 0; }
h1 { font-size: var(--fs-xl); color: var(--text-1); margin: 8px 0; }
.desc { color: var(--text-3); font-size: var(--fs-md); }
.home-link { display: inline-flex; align-items: center; min-height: 44px; color: var(--blue); }
</style>
