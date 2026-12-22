import ast
from pathlib import Path
from types import SimpleNamespace as S
from typing import Optional, Any
import unittest

class HubFilters(unittest.TestCase):
    def test_filters_and_order(self):
        calls=[]
        class API:
            def list_models(self, **kw):
                calls.append(kw)
                return iter(S(id=f'test/{i}') for i in range(16))
        ns=dict(ModelKind=str,Optional=Optional,Any=Any,HfApi=API,HubSearchResponse=lambda **kw:kw,HubModelSummary=S,
                detect_crispasr_compatibility=lambda *a,**k:dict(crispasr_ready=True,crispasr_backend=None,crispasr_reason=''))
        p=Path(__file__).resolve().parents[1]/'backend/orchestrator/hub_inspect.py'
        names={'_hub_filter_parameters','_hub_gpu_estimates','search_hf_hub'}
        exec(compile(ast.Module(body=[n for n in ast.parse(p.read_text(encoding='utf-8')).body if isinstance(n,ast.FunctionDef) and n.name in names],type_ignores=[]),str(p),'exec'),ns)
        search=ns['search_hf_hub']
        for order,sdk in [('newest','created_at'),('likes','likes'),('downloads','downloads'),('updated','last_modified'),('trending','trending_score')]:
            search('tts','voice',page=2,ready_only=False,format='safetensors',language='es',license='mit',library='transformers',sort=order)
            self.assertEqual(calls[-1],dict(pipeline_tag='text-to-speech', search='voice', sort=sdk, limit=26, filter=['safetensors','transformers','language:es','license:mit']))
        def item(repo,vram,download_only=False):
            return S(kind='tts',repo_id=repo,custom=False,download_only=download_only,runtime_supported=True,installed_quant=None,
                     quants=[S(id='q8',recommended=True,vram_mib=vram,compute_type=None,files=['model.gguf'])])
        catalog=(item('TEST/15',3000),item('test/0',9000),item('test/1',6000),item('test/2',1000,True))
        result=search('tts',ready_only=False,page_size=2,gpu_order=True,gpu_catalog=catalog,gpu_memory=(8192,4096))
        self.assertEqual([(x.repo_id,x.gpu_fit) for x in result['items']],[('test/15','likely_fits'),('test/1','unknown')])
        self.assertEqual(result['gpu_candidate_limit'],120)
        self.assertEqual(ns['_hub_gpu_estimates']('tts',catalog,0,0,None),{})
        self.assertNotIn('test/2',ns['_hub_gpu_estimates']('tts',catalog,8192,4096,None))
        with self.assertRaises(ValueError):
            search('tts',library='https://other.test')
