import { createRouter, createWebHistory } from 'vue-router';
import { getAppBasePath } from '@/config/app-base';
import { getToken } from '@/services/api';
import {
  isOAuthPending,
  isPublicPath,
  markOAuthPending,
  hasOAuthCallbackParams,
} from '@/composables/auth/oauth-guard';

const router = createRouter({
  history: createWebHistory(getAppBasePath()),
  routes: [
    {
      path: '/login',
      name: 'login',
      component: () => import('@/views/LoginView.vue'),
      meta: { public: true },
    },
    {
      path: '/oauth/callback',
      name: 'oauth-callback',
      component: () => import('@/views/OAuthCallbackView.vue'),
      meta: { public: true },
    },
    {
      path: '/',
      redirect: (to) => {
        if (hasOAuthCallbackParams(to.fullPath.split('?')[1] ?? '')) {
          return {
            path: '/oauth/callback',
            query: { code: to.query.code, state: to.query.state },
          };
        }
        return '/spaces';
      },
    },
    {
      path: '/',
      component: () => import('@/layouts/WikiLayout.vue'),
      children: [
        { path: 'spaces', name: 'spaces', component: () => import('@/views/SpacesView.vue') },
        { path: 'my-docs', name: 'my-documents', component: () => import('@/views/MyDocumentsView.vue') },
        {
          // 全文搜索页（筛选 + 命中断片高亮）。此前 SearchView.vue 没有路由，
          // 视图永远渲染不到；顶栏内嵌搜索面板也会跳这里看全部结果
          path: 'search',
          name: 'search',
          component: () => import('@/views/SearchView.vue'),
        },
        {
          path: 'team/:teamId/templates',
          name: 'team-templates',
          component: () => import('@/views/TeamTemplatesView.vue'),
        },
        { path: 'teams', name: 'teams', component: () => import('@/views/TeamsView.vue') },
        {
          path: 'join/:code',
          name: 'team-join',
          component: () => import('@/views/TeamJoinView.vue'),
        },
        { path: 'me', name: 'profile', component: () => import('@/views/ProfileView.vue') },
        {
          path: 'notifications',
          name: 'notifications',
          component: () => import('@/views/NotificationsView.vue'),
        },
        {
          path: 'admin',
          name: 'admin',
          component: () => import('@/views/AdminSettingsView.vue'),
        },
        {
          path: 'code-wiki/:id',
          name: 'code-wiki-progress',
          component: () => import('@/views/CodeWikiProgressView.vue'),
        },
        {
          path: 'space/:spaceId',
          name: 'space',
          component: () => import('@/views/SpaceView.vue'),
        },
        {
          path: 'space/:spaceId/catalog',
          name: 'space-catalog',
          component: () => import('@/views/SpaceCatalogView.vue'),
        },
        {
          path: 'space/:spaceId/page/:pageId',
          name: 'page',
          component: () => import('@/views/PageView.vue'),
        },
        {
          path: 'space/:spaceId/page/:pageId/stream',
          name: 'page-stream',
          component: () => import('@/views/HugeDocView.vue'),
        },
        {
          path: 'space/:spaceId/page/:pageId/edit',
          name: 'page-edit',
          component: () => import('@/views/PageEditView.vue'),
        },
        {
          path: 'space/:spaceId/page/:pageId/conflict',
          name: 'page-conflict',
          component: () => import('@/views/PageConflictView.vue'),
        },
        {
          path: ':pathMatch(.*)*',
          name: 'not-found',
          component: () => import('@/views/NotFoundView.vue'),
          meta: { public: true },
        },
      ],
    },
  ],
});

router.beforeEach((to) => {
  if (to.path !== '/oauth/callback' && to.query.code && to.query.state) {
    markOAuthPending();
    return {
      path: '/oauth/callback',
      query: { code: to.query.code as string, state: to.query.state as string },
      replace: true,
    };
  }

  if (to.path === '/oauth/callback') {
    markOAuthPending();
  }

  if (isPublicPath(to.path) || to.meta.public) return true;
  if (to.name === 'not-found') return true;
  if (isOAuthPending()) return true;
  if (!getToken()) {
    return {
      name: 'login',
      query: { redirect: to.fullPath },
    };
  }
  return true;
});

export default router;
