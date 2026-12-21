from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("production", "0017_productionplan_finished_goods_warehouse_fk"),
    ]

    operations = [
        migrations.AddField(
            model_name="productionplan",
            name="expand_intermediates",
            field=models.BooleanField(
                default=False,
                help_text="中間品の子計画を作らず、中間品を材料まで展開して所要部品にします。",
                verbose_name="中間品を展開",
            ),
        ),
    ]
