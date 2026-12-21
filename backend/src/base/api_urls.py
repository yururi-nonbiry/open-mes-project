from django.urls import include, path
from rest_framework.routers import DefaultRouter

from .api import (
    AppInfoView,
    FeatureOptionsView,
    CsvColumnMappingViewSet,
    HealthCheckView,
    MobileMenuView,
    ModelDisplaySettingViewSet,
    ModelFieldsView,
    PickingSearchFieldsView,
    ChildPlanModeView,
    ReceiptLocationCheckView,
    QrCodeActionViewSet,
    ScheduleDateDefaultsView,
    TerminologyView,
    WorkflowVisibilityView,
)

app_name = "base_api"

router = DefaultRouter()
router.register(r"csv-mappings", CsvColumnMappingViewSet, basename="csv-mapping")
router.register(r"model-display-settings", ModelDisplaySettingViewSet, basename="model-display-setting")
router.register(r"qr-code-actions", QrCodeActionViewSet, basename="qr-code-action")

urlpatterns = [
    path("info/", AppInfoView.as_view(), name="app-info"),
    path("feature-options/", FeatureOptionsView.as_view(), name="feature-options"),
    path("schedule-date-defaults/", ScheduleDateDefaultsView.as_view(), name="schedule-date-defaults"),
    path("receipt-location-check/", ReceiptLocationCheckView.as_view(), name="receipt-location-check"),
    path("child-plan-mode/", ChildPlanModeView.as_view(), name="child-plan-mode"),
    path("picking-search-fields/", PickingSearchFieldsView.as_view(), name="picking-search-fields"),
    path("terminology/", TerminologyView.as_view(), name="terminology"),
    path("workflow-visibility/", WorkflowVisibilityView.as_view(), name="workflow-visibility"),
    path("mobile-menu/", MobileMenuView.as_view(), name="mobile-menu"),
    path("health/", HealthCheckView.as_view(), name="health-check"),
    path("model-fields/", ModelFieldsView.as_view(), name="model-fields"),
    path(
        "csv-import-status/<str:pk>/",
        CsvColumnMappingViewSet.as_view({"get": "get_task_status"}),
        name="csv-import-status",
    ),
    path(
        "csv-import-cancel/<str:pk>/",
        CsvColumnMappingViewSet.as_view({"post": "cancel_task"}),
        name="csv-import-cancel",
    ),
    path("", include(router.urls)),
]
