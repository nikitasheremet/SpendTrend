import { createRouter, createWebHistory, type RouteRecordRaw } from 'vue-router'
import HomeView from '../views/HomeView.vue'
import AddDataView from '../views/AddDataView.vue'
import ExpenseDataView from '../views/ExpenseDataView.vue'
import ManageCategoriesView from '../views/ManageCategoriesView.vue'
import IncomeDataView from '@/views/IncomeDataView.vue'
import LoginView from '@/views/LoginView.vue'
import { DESIGN_PATH, LOGIN_PATH } from './paths'

// The design catalogue is for local dev only. Vite replaces MODE with a literal at
// build time, so production ('production') and dev-site ('dev') builds drop this
// route and the catalogue's code. Don't gate on import.meta.env.DEV: build:dev sets
// NODE_ENV=dev, which makes DEV true on the dev site.
const localDevOnlyRoutes: RouteRecordRaw[] =
  import.meta.env.MODE === 'development'
    ? [{ path: DESIGN_PATH, component: () => import('@/views/DesignCatalogueView.vue') }]
    : []

const router = createRouter({
  history: createWebHistory(),
  routes: [
    {
      path: '/',
      component: HomeView,
    },
    {
      path: '/expensedata',
      component: ExpenseDataView,
    },
    {
      path: '/addData',
      component: AddDataView,
    },
    {
      path: '/manageCategories',
      component: ManageCategoriesView,
    },
    {
      path: '/incomedata',
      component: IncomeDataView,
    },
    {
      path: LOGIN_PATH,
      component: LoginView,
    },
    ...localDevOnlyRoutes,
  ],
})

export default router
